from __future__ import annotations

import base64
import binascii
import re
import secrets
import time
import uuid
from datetime import timedelta
from functools import partial
from typing import Annotated
from xml.etree import ElementTree as ET

import anyio
from fastapi import Depends, HTTPException, Query, Request
from fastapi.responses import Response
from mosp import host
from mosp.api.routing import Router
from mosp.core.datetime_utils import iso_or_none, utc_now_naive
from mosp.core.identifiers import try_uuid
from mosp.core.valkey import get_valkey
from mosp.security import api_tokens
from mosp.security.auth import require_admin, require_authenticated
from mosp.security.permissions import has_permission
from mosp.security.rate_limit import sliding_window_allow
from mosp.security.roles import ROLE_ADMIN, attach_effective_role
from mosp.security.svg import SvgError, sanitise_svg
from mosp.security.xml import parse_untrusted_xml
from mosp.services.hierarchy import (
    lock_hierarchy,
    refuse_sibling_name,
    validate_parent,
)
from mosp.services.text import clean_text
from sqlalchemy import String, func, or_
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.api.deps import DbId, PageLimit, PageOffset
from app.api.downloads import attachment_media_type, content_disposition_attachment
from app.api.payloads import (
    DiagramAIGeneratePayload,
    DiagramCommentCreatePayload,
    DiagramCommentUpdatePayload,
    DiagramCreatePayload,
    DiagramEntityLinkMovePayload,
    DiagramEntityLinkPayload,
    DiagramLockPayload,
    DiagramMetadataLinkPayload,
    DiagramSavePayload,
    DiagramSharePayload,
    DiagramTagCreatePayload,
    DiagramTagUpdatePayload,
    DiagramUpdatePayload,
    FolderCreatePayload,
    FolderUpdatePayload,
    GoogleDriveExportPayload,
    normalise_visibility,
)
from app.core.config import settings
from app.core.diagram_types import (
    AI_DIAGRAM_TYPES,
    AI_TYPE_ERROR,
    normalise_diagram_type,
)
from app.core.features import is_enabled, require_feature
from app.db.models import (
    Diagram,
    DiagramComment,
    DiagramDraft,
    DiagramEntityLink,
    DiagramLock,
    DiagramMetadataLink,
    DiagramShare,
    DiagramTag,
    DiagramTemplate,
    DiagramVersion,
    Folder,
    GlobalDiagramChrome,
    User,
)
from app.db.session import get_db
from app.security.permissions import (
    PERM_DIAGRAM_AI,
    PERM_DIAGRAM_COMMENT,
    PERM_DIAGRAM_EXPORT,
    PERM_DIAGRAM_READ_PRIVATE,
    PERM_DIAGRAM_WRITE,
    PERM_FOLDER_MANAGE,
)
from app.services import ai_history, google_drive
from app.services.canvas_xml import (
    DEFAULT_CANVAS_XML,
    CanvasError,
    drawio_file,
    validate_canvas_xml,
)
from app.services.diagram_ai import (
    DiagramAIError,
    generate_diagram_code,
    sent_source,
    sent_turns,
)
from app.services.diagram_ai import (
    ai_status as diagram_ai_status,
)
from app.services.diagram_theme import normalise_diagram_theme
from app.services.entity_changelog import (
    diagram_changelog_state,
    folder_changelog_state,
    list_entity_changelogs,
    record_entity_changelog,
)
from app.services.notifications import send_diagram_share_email

router = Router()

MIB = 1024 * 1024
# A diagram's BPMN source and its rendered SVG are each read whole; larger
# documents are refused before parsing.
MAX_XML_BYTES = 3 * MIB

BPMN_NS = "http://www.omg.org/spec/BPMN/20100524/MODEL"
# Sequence and flowchart source: Mermaid documents of a few kilobytes; the
# bound keeps every scan of the text below within a fixed budget.
MAX_TEXT_SOURCE_CHARS = 1_000_000

DEFAULT_BPMN_XML = """<?xml version="1.0" encoding="UTF-8"?>
<bpmn:definitions xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"
  xmlns:bpmn="http://www.omg.org/spec/BPMN/20100524/MODEL"
  xmlns:bpmndi="http://www.omg.org/spec/BPMN/20100524/DI"
  xmlns:dc="http://www.omg.org/spec/DD/20100524/DC"
  xmlns:di="http://www.omg.org/spec/DD/20100524/DI"
  id="Definitions_1" targetNamespace="https://midena.example.com/schema/bpmn">
  <bpmn:process id="Process_1" isExecutable="false">
    <bpmn:startEvent id="StartEvent_1" name="Start" />
  </bpmn:process>
  <bpmndi:BPMNDiagram id="BPMNDiagram_1">
    <bpmndi:BPMNPlane id="BPMNPlane_1" bpmnElement="Process_1">
      <bpmndi:BPMNShape id="StartEvent_1_di" bpmnElement="StartEvent_1">
        <dc:Bounds x="152" y="102" width="36" height="36" />
      </bpmndi:BPMNShape>
    </bpmndi:BPMNPlane>
  </bpmndi:BPMNDiagram>
</bpmn:definitions>"""

DEFAULT_SEQUENCE_TEXT = """title MIDENA web sequence diagram
participant User
participant MIDENA
User->MIDENA: Open diagram
MIDENA-->User: Render read-only or editable view
"""

DEFAULT_FLOWCHART_TEXT = """flowchart LR
    A["Start"]
    B["Process"]
    C["End"]
    A-->B
    B-->C
"""

TAG_COLOURS = [
    "#6f42c1",
    "#0d6efd",
    "#198754",
    "#dc3545",
    "#fd7e14",
    "#20c997",
    "#0dcaf0",
    "#d63384",
    "#6610f2",
    "#6c757d",
]
_SLUG_KEEP = frozenset("abcdefghijklmnopqrstuvwxyz0123456789")


def _slugify(value: str) -> str:
    out: list[str] = []
    for ch in value.strip().lower():
        if ch in _SLUG_KEEP:
            out.append(ch)
        elif out and out[-1] != "-":
            out.append("-")
    return "".join(out).strip("-")[:200] or "item"


def _clean_tag_name(value: str | None) -> str:
    name = str(value or "").strip()
    if not name:
        raise HTTPException(status_code=400, detail="Tag name must not be empty")
    if len(name) > 80:
        raise HTTPException(
            status_code=400, detail="Tag name must be at most 80 characters"
        )
    return name


def _sql_like_escape(value: str) -> str:
    return value.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")


def _tag_json_text_like_pattern(value: str) -> str:
    # Diagram.tags is stored as JSONB. Matching the quoted JSON string avoids
    # broad substring matches where a tag such as "prod" also matches
    # "production". Tags are normalised to lower case before filtering.
    return f'%"{_sql_like_escape(value.lower())}"%'


def _random_tag_colour() -> str:
    return secrets.choice(TAG_COLOURS)


def _tag_to_dict(row: DiagramTag, count: int = 0) -> dict:
    return {
        "id": row.id,
        "name": row.name,
        "tag": row.name,
        "name_lower": row.name_lower,
        "color": row.color,
        "count": count,
        "created_at": row.created_at,
        "updated_at": row.updated_at,
    }


def _diagram_tag_counts(rows: list[Diagram]) -> tuple[dict[str, int], dict[str, str]]:
    counts: dict[str, int] = {}
    labels: dict[str, str] = {}
    for row in rows:
        for raw in row.tags or []:
            tag = str(raw or "").strip()
            if not tag:
                continue
            key = tag.lower()
            labels.setdefault(key, tag)
            counts[key] = counts.get(key, 0) + 1
    return counts, labels


def _ensure_diagram_tags(db: Session, tags: list[str]) -> None:
    for raw in tags:
        tag = _clean_tag_name(raw)
        key = tag.lower()
        exists = db.query(DiagramTag).filter(DiagramTag.name_lower == key).one_or_none()
        if exists:
            continue
        db.add(DiagramTag(name=tag, name_lower=key, color=_random_tag_colour()))
    db.flush()


def _replace_tag_on_diagrams(db: Session, old_name: str, new_name: str) -> int:
    old_key = old_name.lower()
    changed = 0
    pattern = _tag_json_text_like_pattern(old_key)
    candidates = (
        db.query(Diagram)
        .filter(func.lower(func.cast(Diagram.tags, String)).like(pattern, escape="\\"))
        .all()
    )
    for diagram in candidates:
        tags = []
        seen: set[str] = set()
        did_change = False
        for raw in diagram.tags or []:
            tag = str(raw or "").strip()
            if not tag:
                continue
            if tag.lower() == old_key:
                tag = new_name
                did_change = True
            key = tag.lower()
            if key in seen:
                did_change = True
                continue
            seen.add(key)
            tags.append(tag)
        if did_change:
            diagram.tags = tags
            db.add(diagram)
            changed += 1
    if changed:
        db.flush()
    return changed


# ---------------------------------------------------------------------------
# Diagram source validation
# ---------------------------------------------------------------------------
#
# Every check below that reads user text is linear in its length: plain
# searches and single-character classes only, never a repeat followed by
# something it must find later, which a search would retry from every start
# position (tests/test_diagram_validation.py times the costliest inputs).


def _has_control_characters(value: str) -> bool:
    """NUL and the C0 controls other than tab, line feed and carriage return:
    PostgreSQL text cannot hold NUL, and none belongs in diagram source."""
    return any((ord(ch) < 32 and ch not in "\t\n\r") or ch == "\x7f" for ch in value)


def _has_markup_tag(value: str) -> bool:
    """Whether the text holds something a browser would read as a tag: "<"
    followed by a letter, "/" or "!", with a ">" somewhere after it."""
    start = 0
    while True:
        index = value.find("<", start)
        if index < 0 or index + 1 >= len(value):
            return False
        following = value[index + 1]
        if following.isascii() and (following.isalpha() or following in "/!"):
            return value.find(">", index + 2) >= 0
        start = index + 1


def _validate_bpmn_xml(xml: str | None) -> str:
    value = (xml or "").strip()
    if not value:
        raise HTTPException(status_code=400, detail="BPMN XML must not be empty")
    try:
        root = parse_untrusted_xml(value, strict=True, max_bytes=MAX_XML_BYTES)
    except ET.ParseError:
        raise HTTPException(
            status_code=400,
            detail=(
                f"BPMN XML must be well-formed, at most {MAX_XML_BYTES // MIB} MiB, "
                "and hold no "
                "document type declaration or processing instruction"
            ),
        ) from None
    if root.tag != f"{{{BPMN_NS}}}definitions":
        raise HTTPException(status_code=400, detail="Expected BPMN definitions XML")
    return value


def _validate_svg_xml(svg: str | None) -> str | None:
    """The stored form of a browser-rendered SVG: rebuilt from an allowlist."""
    if svg is None or not svg.strip():
        return None
    try:
        return sanitise_svg(svg, max_bytes=MAX_XML_BYTES)
    except SvgError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from None


def _validate_rendered_svg_for_save(svg: str | None, diagram_label: str) -> str:
    value = _validate_svg_xml(svg)
    if not value:
        raise HTTPException(
            status_code=400,
            detail=f"Validate the {diagram_label} before saving. Fix any syntax errors and try again.",
        )
    return value


def _normalize_diagram_type(value: str | None) -> str:
    try:
        return normalise_diagram_type(value)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from None


def _normalize_visibility(value: str | None) -> str:
    try:
        return normalise_visibility(value)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from None


def _diagram_visibility(row: Diagram) -> str:
    if row.visibility in {"private", "internal", "public"}:
        return row.visibility
    return "private"


def _is_public_diagram(db: Session, row: Diagram) -> bool:
    """Public in effect: marked public while the installation offers public
    diagrams. Turning the feature off withdraws every public link at once."""
    return _diagram_visibility(row) == "public" and is_enabled("public_diagrams", db)


def _validate_text_source(text: str | None, label: str) -> str:
    value = (text or "").strip()
    if not value:
        raise HTTPException(status_code=400, detail=f"{label} code must not be empty")
    if len(value) > MAX_TEXT_SOURCE_CHARS:
        raise HTTPException(status_code=413, detail=f"{label} code is too long")
    if _has_control_characters(value):
        raise HTTPException(
            status_code=400, detail=f"{label} code contains control characters"
        )
    lower = value.lower()
    if (
        "<script" in lower
        or "javascript:" in lower
        or "<?xml" in lower
        or "<!doctype" in lower
    ):
        raise HTTPException(
            status_code=400, detail=f"{label} code contains unsafe markup"
        )
    return value


# Statement words Mermaid's sequence syntax reads as a participant's links,
# menu or properties ("details" reads an element of the page by its id), and
# "click", which no sequence diagram has. The shared converter
# (services/ui/public/pages/mermaid-source.js) drops each; the server keeps
# none of them.
_SEQUENCE_LINK_WORDS = ("links", "link", "properties", "details", "click")
# A part of every arrow the converter reads. A line whose text before its
# first colon holds one is a message, so a participant may be called "Links
# Service".
_SEQUENCE_ARROW_PARTS = (
    "->",
    "<-",
    "-x",
    "-X",
    "-)",
    "x-",
    "X-",
    "-|",
    "-\\",
    "-/",
    "/|-",
    "\\|-",
    "//-",
    "\\\\-",
    "-#",
)


def _is_sequence_link_statement(line: str) -> bool:
    """A line Mermaid reads as `link`, `links`, `properties`, `details` or
    `click`: the word, a space, and no arrow before the first colon. Plain
    searches over the one line."""
    stripped = line.strip()
    lower = stripped[:11].lower()
    for word in _SEQUENCE_LINK_WORDS:
        if lower.startswith(word) and stripped[len(word) : len(word) + 1] in (
            " ",
            "\t",
        ):
            colon = stripped.find(":")
            if colon < 0:
                return True
            head = stripped[:colon]
            return not any(part in head for part in _SEQUENCE_ARROW_PARTS)
    return False


def _validate_sequence_text(text: str | None) -> str:
    value = _validate_text_source(text, "Sequence diagram")
    if _has_markup_tag(value):
        raise HTTPException(
            status_code=400,
            detail="HTML markup is not allowed in sequence diagram code",
        )
    # Mermaid applies a %%{ … }%% directive wherever it stands; MIDENA sets
    # the configuration itself.
    if "%%{" in value:
        raise HTTPException(
            status_code=400,
            detail="Configuration directives are not allowed in sequence diagram code",
        )
    if any(_is_sequence_link_statement(line) for line in value.splitlines()):
        raise HTTPException(
            status_code=400,
            detail=(
                "Participant links, menus and properties are not allowed in "
                "sequence diagram code"
            ),
        )
    return value


def _validate_flowchart_text(text: str | None) -> str:
    return _validate_text_source(text, "Flowchart")


def _validate_canvas_xml(xml: str | None) -> str:
    """A canvas's mxGraph model, held to app.services.canvas_xml's allowlist
    within the bound every diagram XML document has."""
    try:
        return validate_canvas_xml(xml, max_bytes=MAX_XML_BYTES)
    except CanvasError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from None


DEFAULT_SOURCES = {
    "bpmn": DEFAULT_BPMN_XML,
    "sequence": DEFAULT_SEQUENCE_TEXT,
    "flowchart": DEFAULT_FLOWCHART_TEXT,
    "canvas": DEFAULT_CANVAS_XML,
}
_SAVE_LABELS = {
    "sequence": "sequence diagram",
    "flowchart": "flowchart",
    "canvas": "canvas",
}
# The fields a creation can give its source in: none goes with a template.
_CREATE_SOURCE_FIELDS = (
    "bpmn_xml",
    "sequence_text",
    "flowchart_text",
    "source_text",
    "svg_xml",
)


def _validate_source(diagram_type: str, source: str | None) -> str:
    """Source of one type through that type's validator: the one dispatch
    for creation, saves, drafts and templates."""
    if diagram_type == "sequence":
        return _validate_sequence_text(source)
    if diagram_type == "flowchart":
        return _validate_flowchart_text(source)
    if diagram_type == "canvas":
        return _validate_canvas_xml(source)
    return _validate_bpmn_xml(source)


def _source_from_template(
    db: Session, payload: DiagramCreatePayload
) -> tuple[str, str, str | None]:
    """Version 1 of a diagram created from a template: the template's type,
    source and preview, validated again as typed source would be."""
    if any(getattr(payload, field) is not None for field in _CREATE_SOURCE_FIELDS):
        raise HTTPException(
            status_code=400,
            detail="Start from a template or give the diagram's source, not both",
        )
    template = db.get(DiagramTemplate, payload.template_id)
    if template is None:
        raise HTTPException(status_code=400, detail="Unknown template")
    diagram_type = _normalize_diagram_type(template.diagram_type)
    if (
        "diagram_type" in payload.model_fields_set
        and payload.diagram_type != diagram_type
    ):
        raise HTTPException(
            status_code=400,
            detail="The diagram type differs from the template's type",
        )
    return (
        diagram_type,
        _validate_source(diagram_type, template.source_text),
        _validate_svg_xml(template.svg_xml),
    )


def _source_for_create(
    db: Session, payload: DiagramCreatePayload
) -> tuple[str, str, str | None]:
    if payload.template_id is not None:
        return _source_from_template(db, payload)
    diagram_type = _normalize_diagram_type(payload.diagram_type)
    typed = {
        "sequence": payload.sequence_text,
        "flowchart": payload.flowchart_text,
        "bpmn": payload.bpmn_xml,
        "canvas": None,
    }[diagram_type]
    source = typed or payload.source_text or DEFAULT_SOURCES[diagram_type]
    return (
        diagram_type,
        _validate_source(diagram_type, source),
        _validate_svg_xml(payload.svg_xml),
    )


def _source_for_save(
    payload: DiagramSavePayload, fallback_type: str
) -> tuple[str, str, str | None]:
    diagram_type = _normalize_diagram_type(payload.diagram_type or fallback_type)
    if diagram_type == "sequence":
        source = payload.sequence_text or payload.source_text or payload.bpmn_xml
    elif diagram_type == "flowchart":
        source = (
            payload.flowchart_text
            or payload.source_text
            or payload.bpmn_xml
            or DEFAULT_FLOWCHART_TEXT
        )
    elif diagram_type == "canvas":
        source = payload.source_text
    else:
        source = payload.bpmn_xml or payload.source_text
    source_text = _validate_source(diagram_type, source)
    if diagram_type == "bpmn":
        return diagram_type, source_text, _validate_svg_xml(payload.svg_xml)
    return (
        diagram_type,
        source_text,
        _validate_rendered_svg_for_save(payload.svg_xml, _SAVE_LABELS[diagram_type]),
    )


def _version_source(row: DiagramVersion | None, diagram_type: str | None) -> str:
    normalized_type = _normalize_diagram_type(
        diagram_type or (row.diagram_type if row else None) or "bpmn"
    )
    if normalized_type == "sequence":
        if not row:
            return DEFAULT_SEQUENCE_TEXT
        return (
            row.sequence_text
            or row.source_text
            or row.bpmn_xml
            or DEFAULT_SEQUENCE_TEXT
        )
    if normalized_type == "flowchart":
        if not row:
            return DEFAULT_FLOWCHART_TEXT
        return (
            row.flowchart_text
            or row.source_text
            or row.bpmn_xml
            or DEFAULT_FLOWCHART_TEXT
        )
    if normalized_type == "canvas":
        if not row:
            return DEFAULT_CANVAS_XML
        return row.source_text or row.bpmn_xml or DEFAULT_CANVAS_XML
    if not row:
        return DEFAULT_BPMN_XML
    return row.bpmn_xml or row.source_text or DEFAULT_BPMN_XML


def _version_text_columns(diagram_type: str, source_text: str) -> dict[str, str | None]:
    return {
        "sequence_text": source_text if diagram_type == "sequence" else None,
        "flowchart_text": source_text if diagram_type == "flowchart" else None,
    }


def _source_file(diagram: Diagram, ver: DiagramVersion | None) -> tuple[str, str, str]:
    """A diagram's source as a file: its text, extension and media type. A
    canvas leaves as a draw.io file holding its one page."""
    diagram_type = diagram.diagram_type or "bpmn"
    if diagram_type == "flowchart":
        return _version_source(ver, "flowchart"), "mmd", "text/plain"
    if diagram_type == "sequence":
        return _version_source(ver, "sequence"), "wsd", "text/plain"
    if diagram_type == "canvas":
        return drawio_file(_version_source(ver, "canvas")), "drawio", "application/xml"
    return _version_source(ver, "bpmn"), "bpmn", "application/xml"


def _source_download(diagram: Diagram, ver: DiagramVersion | None) -> Response:
    """A diagram's source as an attachment, typed so no browser runs it: XML
    can carry XHTML a browser would run, so it is never served as XML, and
    the file keeps its .bpmn or .drawio name."""
    source, ext, media = _source_file(diagram, ver)
    return Response(
        source,
        media_type=attachment_media_type(media),
        headers={
            "Content-Disposition": content_disposition_attachment(
                f"{diagram.slug or diagram.uuid}.{ext}"
            )
        },
    )


def _svg_download(diagram: Diagram, ver: DiagramVersion | None) -> Response:
    if not ver or not ver.svg_xml:
        raise HTTPException(
            status_code=404, detail="No SVG export stored for this diagram"
        )
    return Response(
        ver.svg_xml,
        media_type=attachment_media_type("image/svg+xml"),
        headers={
            "Content-Disposition": content_disposition_attachment(
                f"{diagram.slug or diagram.uuid}.svg"
            ),
            "Content-Security-Policy": "default-src 'none'; sandbox",
        },
    )


def _new_public_token() -> str:
    return secrets.token_urlsafe(36)


def _absolute_url(path: str) -> str:
    """A link for mail: only from MIDENA_PUBLIC_BASE_URL (required), never
    from a request's Host header, which the client chooses."""
    return f"{settings.public_base_url.rstrip('/')}{path}"


def _effective_role(db: Session, user: User) -> str:
    return attach_effective_role(db, user)


def _can_read_private(db: Session, user: User) -> bool:
    return _effective_role(db, user) == ROLE_ADMIN or has_permission(
        db, user, PERM_DIAGRAM_READ_PRIVATE
    )


def _require_perm(db: Session, user: User, code: str, label: str) -> None:
    if _effective_role(db, user) == ROLE_ADMIN:
        return
    if not has_permission(db, user, code):
        raise HTTPException(status_code=403, detail=f"{label} permission required")


def _diagram_query_for_user(db: Session, user: User, *, api_token: bool = False):
    """The diagrams ``user`` may read. Through an API token (another
    application acting as the account), only those whose owner allowed API
    access: the routes in route_policy.TOKEN_READS pass ``api_token``."""
    qry = db.query(Diagram)
    if api_token:
        qry = qry.filter(Diagram.api_access.is_(True))
    if _can_read_private(db, user):
        return qry
    shared_ids = db.query(DiagramShare.diagram_id).filter(
        DiagramShare.user_id == user.id
    )
    return qry.filter(
        or_(
            Diagram.visibility.in_(["internal", "public"]),
            Diagram.created_by_user_id == user.id,
            Diagram.id.in_(shared_ids),
        )
    )


def _via_api_token(request: Request) -> bool:
    """Whether an API token, not a browser session, verified the request."""
    return api_tokens.verified_token(request) is not None


def _can_manage_sharing(db: Session, diagram: Diagram, user: User) -> bool:
    return (
        _effective_role(db, user) == ROLE_ADMIN or diagram.created_by_user_id == user.id
    )


def _can_delete_diagram(db: Session, diagram: Diagram, user: User) -> bool:
    return (
        _effective_role(db, user) == ROLE_ADMIN or diagram.created_by_user_id == user.id
    )


def _writable_diagram_ids(db: Session, user: User, rows: list[Diagram]) -> set[int]:
    """The diagrams among ``rows`` that ``user`` may change, in at most one
    share query: administrators, and holders of diagram.write who created a
    diagram or are its editors. The one home of the write rule."""
    if _effective_role(db, user) == ROLE_ADMIN:
        return {row.id for row in rows}
    if not rows or not has_permission(db, user, PERM_DIAGRAM_WRITE):
        return set()
    editing = {
        diagram_id
        for (diagram_id,) in db.query(DiagramShare.diagram_id).filter(
            DiagramShare.user_id == user.id,
            DiagramShare.role == "editor",
            DiagramShare.diagram_id.in_([row.id for row in rows]),
        )
    }
    return {
        row.id for row in rows if row.created_by_user_id == user.id or row.id in editing
    }


def _can_write_diagram(db: Session, diagram: Diagram, user: User) -> bool:
    return diagram.id in _writable_diagram_ids(db, user, [diagram])


def _parse_diagram_uuid(diagram_ref: str) -> uuid.UUID:
    """Diagrams are addressed by UUID only, in its one spelling (try_uuid);
    anything else names no diagram."""
    parsed = try_uuid(diagram_ref)
    if parsed is None:
        raise HTTPException(status_code=404, detail="Diagram not found")
    return parsed


def _get_public_diagram(db: Session, diagram_uuid: str, public_token: str) -> Diagram:
    """A public diagram, by its UUID and its public token together. Every
    refusal is the same 404, so an answer says nothing about which part was
    wrong or whether the diagram exists."""
    val = _parse_diagram_uuid(diagram_uuid)
    token = public_token.strip()
    if not token or len(token) > 96 or not is_enabled("public_diagrams", db):
        raise HTTPException(status_code=404, detail="Diagram not found")
    diagram = (
        db.query(Diagram)
        .filter(Diagram.uuid == val, Diagram.visibility == "public")
        .one_or_none()
    )
    if diagram is None or not secrets.compare_digest(
        diagram.public_token.encode(), token.encode()
    ):
        raise HTTPException(status_code=404, detail="Diagram not found")
    return diagram


def _get_diagram(
    db: Session,
    diagram_ref: str,
    user: User,
    *,
    require_write: bool = False,
    for_update: bool = False,
    api_token: bool = False,
) -> Diagram:
    qry = _diagram_query_for_user(db, user, api_token=api_token).filter(
        Diagram.uuid == _parse_diagram_uuid(diagram_ref)
    )
    if for_update:
        # Saves, locks and visibility changes to one diagram take its row in
        # turn, so version numbers and lock ownership cannot race.
        qry = qry.with_for_update(of=Diagram)
    diagram = qry.one_or_none()
    if not diagram:
        raise HTTPException(status_code=404, detail="Diagram not found")
    if require_write and not _can_write_diagram(db, diagram, user):
        raise HTTPException(status_code=403, detail="Diagram write permission required")
    return diagram


def _named_folder(db: Session, folder_id: uuid.UUID | None) -> Folder | None:
    """The folder a request body names by its UUID, or None for no folder."""
    if folder_id is None:
        return None
    folder = db.query(Folder).filter(Folder.uuid == folder_id).one_or_none()
    if folder is None:
        raise HTTPException(status_code=400, detail="Unknown folder")
    return folder


def _routed_folder(db: Session, folder_ref: str) -> Folder:
    """The folder a path names by its UUID, in its one spelling (try_uuid)."""
    parsed = try_uuid(folder_ref)
    folder = (
        db.query(Folder).filter(Folder.uuid == parsed).one_or_none()
        if parsed is not None
        else None
    )
    if folder is None:
        raise HTTPException(status_code=404, detail="Folder not found")
    return folder


def _folder_name(
    db: Session, name: str, parent: Folder | None, folder: Folder | None = None
) -> str:
    """The folder's name, refused when blank or when a sibling has it.

    Called after validate_parent, whose lock serialises folder changes.
    """
    name = clean_text(
        name, max_len=200, required=True, label="Folder name", single_line=True
    )
    refuse_sibling_name(
        db, Folder, name, parent.id if parent else None, folder.id if folder else None
    )
    return name


def _current_version(db: Session, diagram: Diagram) -> DiagramVersion | None:
    if diagram.current_version_id:
        row = (
            db.query(DiagramVersion)
            .filter(
                DiagramVersion.id == diagram.current_version_id,
                DiagramVersion.diagram_id == diagram.id,
            )
            .one_or_none()
        )
        if row:
            return row
    return (
        db.query(DiagramVersion)
        .filter(DiagramVersion.diagram_id == diagram.id)
        .order_by(DiagramVersion.version_number.desc())
        .first()
    )


def _active_lock(db: Session, diagram: Diagram) -> DiagramLock | None:
    lock = (
        db.query(DiagramLock).filter(DiagramLock.diagram_id == diagram.id).one_or_none()
    )
    if not lock:
        return None
    if lock.expires_at and lock.expires_at < utc_now_naive():
        db.delete(lock)
        db.flush()
        return None
    return lock


def _ensure_lock_allows_write(db: Session, diagram: Diagram, user: User) -> None:
    lock = _active_lock(db, diagram)
    if lock and lock.user_id != user.id:
        raise HTTPException(status_code=423, detail="Diagram is locked by another user")


def _folder_to_dict(row: Folder, diagram_count: int = 0) -> dict:
    """A folder as KEEN's document folders are given: named by its UUID, with
    its parent's UUID and the number of diagrams filed in it that the reader
    may see."""
    return {
        "id": str(row.uuid),
        "name": row.name,
        "parent_id": str(row.parent.uuid) if row.parent else None,
        "description": row.description,
        "sort_order": row.sort_order,
        "diagram_count": diagram_count,
        "created_at": row.created_at,
        "updated_at": row.updated_at,
    }


def _diagram_summary(db: Session, row: Diagram) -> dict:
    ver = _current_version(db, row)
    lock = _active_lock(db, row)
    public = _is_public_diagram(db, row)
    return {
        "id": row.id,
        "uuid": str(row.uuid),
        "diagram_type": row.diagram_type or "bpmn",
        "name": row.name,
        "slug": row.slug,
        "description": row.description,
        "folder_id": str(row.folder.uuid) if row.folder else None,
        "folder_name": row.folder.name if row.folder else None,
        "visibility": _diagram_visibility(row),
        "api_access": row.api_access,
        "public_token": row.public_token if public else None,
        "tags": list(row.tags or []),
        "current_version_id": row.current_version_id,
        "current_version_number": ver.version_number if ver else None,
        "created_by_user_id": row.created_by_user_id,
        "locked": bool(lock),
        "locked_by": lock.user.username if lock and lock.user else None,
        "lock_expires_at": lock.expires_at if lock else None,
        "created_at": row.created_at,
        "updated_at": row.updated_at,
    }


def _entity_link_to_dict(row: DiagramEntityLink) -> dict:
    return {
        "id": row.id,
        "element_id": row.element_id,
        "entity_type": row.entity_type,
        "entity_ref": row.entity_ref,
        "label": row.label or row.entity_ref,
        "url": row.url,
        "metadata": row.metadata_json or {},
        "created_at": row.created_at,
        "updated_at": row.updated_at,
    }


def _entity_links_for_diagram(db: Session, diagram_id: int) -> list[dict]:
    rows = (
        db.query(DiagramEntityLink)
        .filter(DiagramEntityLink.diagram_id == diagram_id)
        .order_by(
            DiagramEntityLink.element_id.asc(), DiagramEntityLink.created_at.asc()
        )
        .all()
    )
    return [_entity_link_to_dict(row) for row in rows]


def _metadata_link_to_dict(row: DiagramMetadataLink) -> dict:
    return {
        "id": row.id,
        "label": row.label,
        "url": row.url,
        "notes": row.notes,
        "created_by_user_id": row.created_by_user_id,
        "created_by_username": row.created_by.username if row.created_by else None,
        "created_at": row.created_at,
        "updated_at": row.updated_at,
    }


def _metadata_links_for_diagram(db: Session, diagram_id: int) -> list[dict]:
    rows = (
        db.query(DiagramMetadataLink)
        .filter(DiagramMetadataLink.diagram_id == diagram_id)
        .order_by(DiagramMetadataLink.created_at.asc(), DiagramMetadataLink.label.asc())
        .all()
    )
    return [_metadata_link_to_dict(row) for row in rows]


def _share_to_dict(row: DiagramShare, *, with_email: bool) -> dict:
    return {
        "id": row.id,
        "diagram_id": row.diagram_id,
        "user_id": row.user_id,
        "username": row.user.username if row.user else None,
        # Account addresses are shown to those who manage the sharing only.
        "email": row.user.email if with_email and row.user else None,
        "role": row.role,
        "created_at": row.created_at,
        "updated_at": row.updated_at,
    }


def _resolve_share_user(db: Session, identifier: str) -> User:
    """The one active account named exactly, by username or account e-mail,
    case aside. The identifier is compared as text, never as a pattern."""
    lowered = identifier.strip().lower()
    if not lowered:
        raise HTTPException(status_code=400, detail="User identifier is required")
    matches = (
        db.query(User)
        .filter(
            User.is_active.is_(True),
            or_(
                func.lower(User.username) == lowered, func.lower(User.email) == lowered
            ),
        )
        .limit(2)
        .all()
    )
    if len(matches) != 1:
        raise HTTPException(status_code=404, detail="Active user not found")
    return matches[0]


def _chrome(db: Session) -> GlobalDiagramChrome | None:
    return db.get(GlobalDiagramChrome, 1)


def _diagram_detail(
    db: Session, row: Diagram, *, include_xml: bool = True, user: User
) -> dict:
    data = _diagram_summary(db, row)
    ver = _current_version(db, row)
    lock = _active_lock(db, row)
    chrome = _chrome(db)
    public = _is_public_diagram(db, row)
    data.update(
        {
            "header_text": (
                row.header_text
                if row.header_text is not None
                else (chrome.header_text if chrome else None)
            ),
            "footer_text": (
                row.footer_text
                if row.footer_text is not None
                else (chrome.footer_text if chrome else None)
            ),
            "embed_url": f"/embed/{row.uuid}/{row.public_token}" if public else None,
            "public_view_url": (
                f"/public/diagrams/{row.uuid}/{row.public_token}.html"
                if public
                else None
            ),
            "entity_links": _entity_links_for_diagram(db, row.id),
            "metadata_links": _metadata_links_for_diagram(db, row.id),
            "diagram_theme": normalise_diagram_theme(
                chrome.theme_settings if chrome else None
            ),
            "can_delete": _can_delete_diagram(db, row, user),
            # Sharing and API access belong to the author and administrators.
            "can_manage_sharing": _can_manage_sharing(db, row, user),
            "can_write": _can_write_diagram(db, row, user),
            # The editor keeps its own lock alive and stands back from
            # another's.
            "lock_held_by_me": lock is not None and lock.user_id == user.id,
        }
    )
    if include_xml:
        data.update(_source_fields(row, ver))
    return data


def _source_fields(row: Diagram, ver: DiagramVersion | None) -> dict:
    current_type = (ver.diagram_type if ver else row.diagram_type) or "bpmn"
    current_source = _version_source(ver, current_type)
    return {
        "bpmn_xml": (
            current_source if current_type != "bpmn" else _version_source(ver, "bpmn")
        ),
        "source_text": current_source,
        "sequence_text": current_source if current_type == "sequence" else None,
        "flowchart_text": current_source if current_type == "flowchart" else None,
        "svg_xml": ver.svg_xml if ver else None,
    }


def _public_diagram_detail(db: Session, row: Diagram) -> dict:
    """What a public link shows: the drawing, its title and chrome, and the
    links readers follow. No account identifiers, sharing, locks, notes or
    who made the links."""
    ver = _current_version(db, row)
    chrome = _chrome(db)
    return {
        "uuid": str(row.uuid),
        "diagram_type": row.diagram_type or "bpmn",
        "name": row.name,
        "description": row.description,
        "visibility": "public",
        "tags": list(row.tags or []),
        "current_version_number": ver.version_number if ver else None,
        "updated_at": row.updated_at,
        "header_text": (
            row.header_text
            if row.header_text is not None
            else (chrome.header_text if chrome else None)
        ),
        "footer_text": (
            row.footer_text
            if row.footer_text is not None
            else (chrome.footer_text if chrome else None)
        ),
        "entity_links": [
            {
                "id": link["id"],
                "element_id": link["element_id"],
                "label": link["label"],
                "url": link["url"],
            }
            for link in _entity_links_for_diagram(db, row.id)
        ],
        "metadata_links": [
            {"id": link["id"], "label": link["label"], "url": link["url"]}
            for link in _metadata_links_for_diagram(db, row.id)
        ],
        "diagram_theme": normalise_diagram_theme(
            chrome.theme_settings if chrome else None
        ),
        **_source_fields(row, ver),
    }


def _version_to_dict(row: DiagramVersion, *, include_xml: bool = False) -> dict:
    data = {
        "id": row.id,
        "diagram_id": row.diagram_id,
        "version_number": row.version_number,
        "diagram_type": row.diagram_type or "bpmn",
        "change_summary": row.change_summary,
        "created_by_user_id": row.created_by_user_id,
        "created_at": row.created_at,
    }
    if include_xml:
        current_type = row.diagram_type or "bpmn"
        current_source = _version_source(row, current_type)
        data["bpmn_xml"] = (
            current_source if current_type != "bpmn" else _version_source(row, "bpmn")
        )
        data["source_text"] = current_source
        data["sequence_text"] = current_source if current_type == "sequence" else None
        data["flowchart_text"] = current_source if current_type == "flowchart" else None
        data["svg_xml"] = row.svg_xml
    return data


@router.get("/v1/folders")
def list_folders(
    user: User = Depends(require_authenticated), db: Session = Depends(get_db)
):
    """Every folder, with the diagrams in each that this account may read.

    Counts follow the read rule of the listing, so a folder's count, the
    total and the unfiled count say nothing of diagrams the reader cannot see.
    """
    rows = (
        db.query(Folder)
        .order_by(
            Folder.parent_id.asc().nullsfirst(),
            Folder.sort_order.asc(),
            Folder.name.asc(),
        )
        .all()
    )
    counts: dict[int | None, int] = {
        folder_id: count
        for folder_id, count in _diagram_query_for_user(db, user)
        .order_by(None)
        .with_entities(Diagram.folder_id, func.count(Diagram.id))
        .group_by(Diagram.folder_id)
    }
    return {
        "items": [_folder_to_dict(row, counts.get(row.id, 0)) for row in rows],
        "total": sum(counts.values()),
        "unfiled_count": counts.get(None, 0),
    }


@router.post("/v1/folders")
def create_folder(
    payload: FolderCreatePayload,
    request: Request,
    user: User = Depends(require_authenticated),
    db: Session = Depends(get_db),
):
    _require_perm(db, user, PERM_FOLDER_MANAGE, "Folder management")
    parent = _named_folder(db, payload.parent_id)
    validate_parent(db, Folder, parent.id if parent else None)
    name = _folder_name(db, payload.name, parent)
    row = Folder(
        name=name,
        slug=_slugify(name),
        parent=parent,
        description=(payload.description or "").strip() or None,
        sort_order=int(payload.sort_order or 0),
        created_by_user_id=user.id,
    )
    db.add(row)
    db.flush()
    record_entity_changelog(
        db,
        entity_type="folder",
        entity_id=row.id,
        action="created",
        before=None,
        after=folder_changelog_state(row),
        user=user,
        request_method=request.method,
        request_path=request.url.path,
    )
    db.commit()
    db.refresh(row)
    return _folder_to_dict(row)


@router.patch("/v1/folders/{folder_id}")
def update_folder(
    folder_id: str,
    payload: FolderUpdatePayload,
    request: Request,
    user: User = Depends(require_authenticated),
    db: Session = Depends(get_db),
):
    _require_perm(db, user, PERM_FOLDER_MANAGE, "Folder management")
    row = _routed_folder(db, folder_id)
    before = folder_changelog_state(row)
    parent = (
        _named_folder(db, payload.parent_id)
        if "parent_id" in payload.model_fields_set
        else row.parent
    )
    # A rename takes the lock too, so the sibling check below is serialised.
    validate_parent(db, Folder, parent.id if parent else None, row.id)
    name = _folder_name(
        db, payload.name if payload.name is not None else row.name, parent, row
    )
    row.name = name
    row.slug = _slugify(name)
    row.parent = parent
    if payload.description is not None:
        row.description = payload.description.strip() or None
    if payload.sort_order is not None:
        row.sort_order = int(payload.sort_order)
    db.add(row)
    db.flush()
    record_entity_changelog(
        db,
        entity_type="folder",
        entity_id=row.id,
        action="updated",
        before=before,
        after=folder_changelog_state(row),
        user=user,
        request_method=request.method,
        request_path=request.url.path,
    )
    db.commit()
    db.refresh(row)
    count = _diagram_query_for_user(db, user).filter(Diagram.folder_id == row.id)
    return _folder_to_dict(row, count.order_by(None).count())


@router.delete("/v1/folders/{folder_id}")
def delete_folder(
    folder_id: str,
    request: Request,
    user: User = Depends(require_authenticated),
    db: Session = Depends(get_db),
):
    """Delete a folder with no folders inside it; its diagrams become unfiled.

    Diagrams stay where they are filed for whoever may read them, and a folder
    manager may not see every diagram, so a folder holding diagrams is still
    deleted. Folders inside it are moved out first, as in KEEN.
    """
    _require_perm(db, user, PERM_FOLDER_MANAGE, "Folder management")
    row = _routed_folder(db, folder_id)
    # Serialised with moves, so no folder arrives inside it while it goes.
    lock_hierarchy(db, Folder)
    if db.query(Folder.id).filter(Folder.parent_id == row.id).first() is not None:
        raise HTTPException(
            status_code=409, detail="Move the folders inside this folder out first"
        )
    before = folder_changelog_state(row)
    db.query(Diagram).filter(Diagram.folder_id == row.id).update(
        {"folder_id": None}, synchronize_session=False
    )
    db.delete(row)
    record_entity_changelog(
        db,
        entity_type="folder",
        entity_id=row.id,
        action="deleted",
        before=before,
        after=None,
        user=user,
        request_method=request.method,
        request_path=request.url.path,
    )
    db.commit()
    return {"ok": True}


@router.get("/v1/diagrams")
def list_diagrams(
    request: Request,
    q: Annotated[str | None, Query(max_length=200)] = None,
    folder_id: uuid.UUID | None = None,
    unfiled: bool = False,
    visibility: Annotated[str | None, Query(max_length=32)] = None,
    diagram_type: Annotated[str | None, Query(max_length=32)] = None,
    tags: Annotated[str | None, Query(max_length=2000)] = None,
    limit: PageLimit = 50,
    offset: PageOffset = 0,
    user: User = Depends(require_authenticated),
    db: Session = Depends(get_db),
):
    qry = _diagram_query_for_user(db, user, api_token=_via_api_token(request))
    if unfiled and folder_id is not None:
        raise HTTPException(
            status_code=400, detail="Choose a folder or unfiled diagrams, not both"
        )
    if unfiled:
        qry = qry.filter(Diagram.folder_id.is_(None))
    elif folder_id is not None:
        # An unknown folder holds nothing.
        qry = qry.filter(
            Diagram.folder_id
            == db.query(Folder.id).filter(Folder.uuid == folder_id).scalar_subquery()
        )
    if visibility:
        qry = qry.filter(Diagram.visibility == _normalize_visibility(visibility))
    if diagram_type:
        qry = qry.filter(Diagram.diagram_type == _normalize_diagram_type(diagram_type))
    selected_tags = [
        t.strip().lower() for t in (tags or "").replace("\n", ",").split(",")
    ][:20]
    selected_tags = [t for t in selected_tags if t]
    for tag in selected_tags:
        qry = qry.filter(
            func.lower(func.cast(Diagram.tags, String)).like(
                _tag_json_text_like_pattern(tag), escape="\\"
            )
        )
    if q and q.strip():
        # Searched as text: % and _ in the query are literal characters.
        needle = q.strip()
        qry = qry.filter(
            or_(
                Diagram.name.icontains(needle, autoescape=True),
                Diagram.description.icontains(needle, autoescape=True),
                func.cast(Diagram.tags, String).icontains(needle, autoescape=True),
            )
        )
    total = qry.order_by(None).count()
    rows = (
        qry.order_by(Diagram.updated_at.desc(), Diagram.name.asc())
        .limit(limit)
        .offset(offset)
        .all()
    )
    # Whether the reader may change each diagram (file it in a folder, say).
    writable = _writable_diagram_ids(db, user, rows)
    return {
        "total": total,
        "limit": limit,
        "offset": offset,
        "items": [
            {**_diagram_summary(db, row), "can_write": row.id in writable}
            for row in rows
        ],
    }


@router.get("/v1/diagram-tags")
def diagram_tag_cloud(
    user: User = Depends(require_authenticated), db: Session = Depends(get_db)
):
    rows = _diagram_query_for_user(db, user).all()
    counts, labels = _diagram_tag_counts(rows)
    tag_rows = {row.name_lower: row for row in db.query(DiagramTag).all()}
    items = []
    for key, count in sorted(counts.items(), key=lambda item: (-item[1], item[0])):
        row = tag_rows.get(key)
        items.append(
            {
                "tag": row.name if row else labels[key],
                "name": row.name if row else labels[key],
                "count": count,
                "color": row.color if row else "#6f42c1",
            }
        )
    return {"items": items[:100]}


@router.get("/v1/tags")
def list_tags(
    user: User = Depends(require_authenticated), db: Session = Depends(get_db)
):
    visible_rows = _diagram_query_for_user(db, user).all()
    counts, _ = _diagram_tag_counts(visible_rows)
    rows = db.query(DiagramTag).order_by(DiagramTag.name_lower.asc()).all()
    return {"items": [_tag_to_dict(row, counts.get(row.name_lower, 0)) for row in rows]}


@router.post("/v1/tags")
def create_tag(
    payload: DiagramTagCreatePayload,
    request: Request,
    user: User = Depends(require_admin),
    db: Session = Depends(get_db),
):
    name = _clean_tag_name(payload.name)
    key = name.lower()
    if db.query(DiagramTag).filter(DiagramTag.name_lower == key).one_or_none():
        raise HTTPException(
            status_code=409, detail="A tag with that name already exists"
        )
    row = DiagramTag(
        name=name,
        name_lower=key,
        color=payload.color or _random_tag_colour(),
    )
    db.add(row)
    db.flush()
    record_entity_changelog(
        db,
        entity_type="diagram_tag",
        entity_id=row.id,
        action="created",
        before=None,
        after=_tag_to_dict(row),
        user=user,
        request_method=request.method,
        request_path=request.url.path,
    )
    db.commit()
    db.refresh(row)
    return _tag_to_dict(row)


@router.patch("/v1/tags/{tag_id}")
def update_tag(
    tag_id: DbId,
    payload: DiagramTagUpdatePayload,
    request: Request,
    user: User = Depends(require_admin),
    db: Session = Depends(get_db),
):
    row = db.query(DiagramTag).filter(DiagramTag.id == tag_id).one_or_none()
    if not row:
        raise HTTPException(status_code=404, detail="Tag not found")
    before = _tag_to_dict(row)
    if payload.name is not None:
        new_name = _clean_tag_name(payload.name)
        new_key = new_name.lower()
        existing = (
            db.query(DiagramTag).filter(DiagramTag.name_lower == new_key).one_or_none()
        )
        if existing and existing.id != row.id:
            raise HTTPException(
                status_code=409, detail="A tag with that name already exists"
            )
        if new_key != row.name_lower:
            _replace_tag_on_diagrams(db, row.name, new_name)
            row.name = new_name
            row.name_lower = new_key
    if "color" in payload.model_fields_set:
        row.color = payload.color or _random_tag_colour()
    db.add(row)
    db.flush()
    record_entity_changelog(
        db,
        entity_type="diagram_tag",
        entity_id=row.id,
        action="updated",
        before=before,
        after=_tag_to_dict(row),
        user=user,
        request_method=request.method,
        request_path=request.url.path,
    )
    db.commit()
    db.refresh(row)
    return _tag_to_dict(row)


@router.get("/v1/users/search")
def search_users(
    q: Annotated[str, Query(max_length=160)] = "",
    _: User = Depends(require_authenticated),
    db: Session = Depends(get_db),
):
    """Usernames for the share dialog. Two characters at least, and usernames
    only: account e-mail addresses are not listed to other accounts."""
    needle = q.strip()
    if len(needle) < 2:
        return {"items": []}
    rows = (
        db.query(User)
        .filter(
            User.is_active.is_(True),
            User.username.icontains(needle, autoescape=True),
        )
        .order_by(User.username.asc())
        .limit(20)
        .all()
    )
    return {"items": [{"id": row.id, "username": row.username} for row in rows]}


def _may_generate_with_ai(db: Session, user: User) -> bool:
    """Whether the account may ask for AI generation: the same permissions
    _generate_ai_diagram_code requires."""
    if _effective_role(db, user) == ROLE_ADMIN:
        return True
    return has_permission(db, user, PERM_DIAGRAM_WRITE) and has_permission(
        db, user, PERM_DIAGRAM_AI
    )


@router.get("/v1/diagram-ai/status")
def get_diagram_ai_status(
    user: User = Depends(require_authenticated), db: Session = Depends(get_db)
):
    status = diagram_ai_status()
    if not is_enabled("ai_generation", db):
        status = {**status, "enabled": False, "model": None}
    # The UI offers AI only to accounts that may use it; the generate routes
    # check again.
    return {**status, "allowed": status["enabled"] and _may_generate_with_ai(db, user)}


def take_rate_limit(
    identifier: str, *, max_attempts: int, window_seconds: int
) -> tuple[bool, int]:
    """Admit and count one attempt in a sliding window, or refuse it.

    Fails closed: without the store, costly work is not started.
    """
    return sliding_window_allow(
        get_valkey(),
        f"{host.name()}:rl:{identifier}",
        max_attempts,
        window_seconds,
    )


def _ai_rate_limit_id(user: User) -> str:
    return f"diagram_ai:user:{user.id}"


# Words that open a sequence statement and seldom open a line of prose, and
# arrows, for telling an AI answer that is sequence code from prose.
_SEQUENCE_KEYWORDS = (
    "sequencediagram",
    "participant",
    "actor",
    "title",
    "note left",
    "note right",
    "note over",
    "loop",
    "alt",
    "opt",
    "par",
    "critical",
    "break",
    "rect",
    "end",
    "activate",
    "deactivate",
    "autonumber",
    "destroy",
)
_SEQUENCE_AI_ARROWS = ("->", "<-", "<>", "-x", "-)")
# A line opening a Mermaid flowchart, as the editor reads one (diagram.js
# normaliseFlowchartSourceForMermaid). Anchored, with no nested quantifiers.
_FLOWCHART_DIRECTIVE = re.compile(
    r"^[ \t]*(?:flowchart|graph)\b", re.IGNORECASE | re.MULTILINE
)


def _validate_ai_generated_code(diagram_type: str, code: str) -> str:
    value = str(code or "").strip()
    if not value:
        raise HTTPException(
            status_code=502, detail="The AI provider returned empty diagram code"
        )
    if diagram_type == "flowchart":
        if not _FLOWCHART_DIRECTIVE.search(value):
            # MIDENA can render a bare edge list by prefixing a directive client-side,
            # but saved AI output should be a complete, portable Mermaid document.
            # A directive after front matter or %% settings already makes one.
            value = f"flowchart LR\n{value}"
        return _validate_source(diagram_type, value)
    if diagram_type == "sequence":
        looks_like_sequence = any(
            line.strip().lower().startswith(_SEQUENCE_KEYWORDS)
            for line in value.splitlines()
        ) or any(arrow in value for arrow in _SEQUENCE_AI_ARROWS)
        if not looks_like_sequence:
            raise HTTPException(
                status_code=502,
                detail="The AI provider returned text that does not look like sequence diagram code",
            )
        return _validate_source(diagram_type, value)
    raise HTTPException(status_code=400, detail=AI_TYPE_ERROR)


def _generate_ai_diagram_code(
    payload: DiagramAIGeneratePayload,
    user: User,
    db: Session,
    *,
    diagram: Diagram | None = None,
):
    _require_perm(db, user, PERM_DIAGRAM_WRITE, "Diagram write")
    if not _may_generate_with_ai(db, user):
        raise HTTPException(status_code=403, detail="AI generation permission required")
    diagram_type = _normalize_diagram_type(payload.diagram_type)
    if diagram_type not in AI_DIAGRAM_TYPES:
        raise HTTPException(status_code=400, detail=AI_TYPE_ERROR)
    if not diagram_ai_status()["enabled"]:
        raise HTTPException(
            status_code=503, detail="AI diagram generation is not configured."
        )
    current_source = payload.current_source
    diagram_id = None
    if diagram is not None:
        _ensure_lock_allows_write(db, diagram, user)
        diagram_id = diagram.id
        if not current_source:
            current_type = _normalize_diagram_type(diagram.diagram_type or diagram_type)
            if current_type == diagram_type:
                current_source = _version_source(
                    _current_version(db, diagram), current_type
                )
    user_id = user.id
    # The request's session holds no transaction across the provider call.
    db.commit()

    # Counted when admitted, in its own transaction: requests sent together
    # cannot share one opening, and a failure later does not uncount it.
    allowed, retry_after = take_rate_limit(
        _ai_rate_limit_id(user),
        max_attempts=settings.ai_rate_limit_attempts,
        window_seconds=settings.ai_rate_limit_window_seconds,
    )
    if not allowed:
        raise HTTPException(
            status_code=429,
            detail="AI generation limit reached. Try again later.",
            headers={"Retry-After": str(retry_after)},
        )

    messages = [m.model_dump() for m in payload.messages]
    if payload.prompt and payload.prompt.strip():
        messages.append({"role": "user", "content": payload.prompt.strip()})
    if not messages:
        raise HTTPException(status_code=400, detail="Prompt is required")

    started = time.monotonic()

    def remember(outcome: str, **outcome_fields) -> None:
        """Record this request in the AI history, once, in its own
        transaction: what the provider was sent, and how it ended."""
        ai_history.record(
            db,
            user_id=user_id,
            diagram_id=diagram_id,
            diagram_type=diagram_type,
            turns=sent_turns(messages),
            current_source=sent_source(current_source),
            model=settings.ai_model.strip(),
            outcome=outcome,
            duration_ms=round((time.monotonic() - started) * 1000),
            **outcome_fields,
        )

    try:
        # Sync route: database work stays off the event loop, and the
        # provider call runs on it.
        answer = anyio.from_thread.run(
            partial(
                generate_diagram_code,
                diagram_type=diagram_type,
                messages=messages,
                current_source=current_source,
            )
        )
    except DiagramAIError as exc:
        remember(
            "refused" if exc.answered else "failed",
            answer=exc.answer,
            detail=str(exc),
            tokens=exc.tokens,
        )
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    except Exception:
        remember("failed", detail="MIDENA could not complete the request.")
        raise

    try:
        code = _validate_ai_generated_code(diagram_type, answer.code)
    except HTTPException as exc:
        remember(
            "refused", answer=answer.code, detail=str(exc.detail), tokens=answer.tokens
        )
        raise
    remember("ok", answer=code, tokens=answer.tokens)
    return {"diagram_type": diagram_type, "code": code, "status": diagram_ai_status()}


@router.post(
    "/v1/diagram-ai/generate", dependencies=[Depends(require_feature("ai_generation"))]
)
def generate_new_diagram_ai_code(
    payload: DiagramAIGeneratePayload,
    user: User = Depends(require_authenticated),
    db: Session = Depends(get_db),
):
    return _generate_ai_diagram_code(payload, user, db)


@router.post(
    "/v1/diagrams/{diagram_ref}/ai/generate",
    dependencies=[Depends(require_feature("ai_generation"))],
)
def generate_existing_diagram_ai_code(
    diagram_ref: str,
    payload: DiagramAIGeneratePayload,
    user: User = Depends(require_authenticated),
    db: Session = Depends(get_db),
):
    diagram = _get_diagram(db, diagram_ref, user, require_write=True)
    return _generate_ai_diagram_code(payload, user, db, diagram=diagram)


@router.post("/v1/diagrams")
def create_diagram(
    payload: DiagramCreatePayload,
    request: Request,
    user: User = Depends(require_authenticated),
    db: Session = Depends(get_db),
):
    _require_perm(db, user, PERM_DIAGRAM_WRITE, "Diagram write")
    folder = _named_folder(db, payload.folder_id)
    diagram_type, source_text, svg_xml = _source_for_create(db, payload)
    visibility = _normalize_visibility(payload.visibility)
    _ensure_diagram_tags(db, payload.tags)
    diagram = Diagram(
        name=payload.name.strip(),
        slug=_slugify(payload.name),
        description=(payload.description or "").strip() or None,
        folder=folder,
        diagram_type=diagram_type,
        visibility=visibility,
        api_access=payload.api_access,
        public_token=_new_public_token(),
        tags=payload.tags,
        header_text=(payload.header_text or None),
        footer_text=(payload.footer_text or None),
        created_by_user_id=user.id,
        updated_by_user_id=user.id,
    )
    db.add(diagram)
    db.flush()
    ver = DiagramVersion(
        diagram_id=diagram.id,
        version_number=1,
        diagram_type=diagram_type,
        source_text=source_text,
        bpmn_xml=source_text,
        **_version_text_columns(diagram_type, source_text),
        svg_xml=svg_xml,
        change_summary="Initial version",
        created_by_user_id=user.id,
    )
    db.add(ver)
    db.flush()
    diagram.current_version_id = ver.id
    db.add(diagram)
    db.flush()
    record_entity_changelog(
        db,
        entity_type="diagram",
        entity_id=diagram.id,
        action="created",
        before=None,
        after=diagram_changelog_state(diagram),
        user=user,
        request_method=request.method,
        request_path=request.url.path,
    )
    record_entity_changelog(
        db,
        entity_type="diagram_version",
        entity_id=ver.id,
        action="created",
        before=None,
        after=_version_to_dict(ver),
        user=user,
        request_method=request.method,
        request_path=request.url.path,
    )
    db.commit()
    db.refresh(diagram)
    return _diagram_detail(db, diagram, user=user)


@router.post("/v1/diagrams/{diagram_ref}/clone")
def clone_diagram(
    diagram_ref: str,
    request: Request,
    user: User = Depends(require_authenticated),
    db: Session = Depends(get_db),
):
    _require_perm(db, user, PERM_DIAGRAM_WRITE, "Diagram write")
    source = _get_diagram(db, diagram_ref, user)
    source_version = (
        db.query(DiagramVersion)
        .filter(DiagramVersion.diagram_id == source.id)
        .order_by(DiagramVersion.version_number.desc())
        .first()
    )
    if not source_version:
        raise HTTPException(status_code=400, detail="Diagram has no version to clone")
    _ensure_diagram_tags(db, list(source.tags or []))

    clone = Diagram(
        name=f"{source.name} (copy)",
        slug=_slugify(f"{source.name} copy"),
        description=source.description,
        folder=source.folder,
        diagram_type=source_version.diagram_type or source.diagram_type or "bpmn",
        # A copy belongs to whoever made it: it starts private, whatever the
        # source's visibility, and carries none of the source's sharing.
        visibility="private",
        public_token=_new_public_token(),
        tags=list(source.tags or []),
        header_text=source.header_text,
        footer_text=source.footer_text,
        created_by_user_id=user.id,
        updated_by_user_id=user.id,
    )
    db.add(clone)
    db.flush()

    clone_version_type = source_version.diagram_type or source.diagram_type or "bpmn"
    clone_source_text = _version_source(source_version, clone_version_type)
    clone_version = DiagramVersion(
        diagram_id=clone.id,
        version_number=1,
        diagram_type=clone_version_type,
        source_text=clone_source_text,
        bpmn_xml=clone_source_text,
        **_version_text_columns(clone_version_type, clone_source_text),
        svg_xml=source_version.svg_xml,
        change_summary=f"Cloned from {source.name}",
        created_by_user_id=user.id,
    )
    db.add(clone_version)
    db.flush()
    clone.current_version_id = clone_version.id

    for link in source.links or []:
        db.add(
            DiagramEntityLink(
                diagram_id=clone.id,
                element_id=link.element_id,
                entity_type=link.entity_type,
                entity_ref=link.entity_ref,
                label=link.label,
                url=link.url,
                metadata_json=dict(link.metadata_json or {}),
                created_by_user_id=user.id,
            )
        )
    for metadata_link in source.metadata_links or []:
        db.add(
            DiagramMetadataLink(
                diagram_id=clone.id,
                label=metadata_link.label,
                url=metadata_link.url,
                notes=metadata_link.notes,
                created_by_user_id=user.id,
            )
        )
    db.add(clone)
    db.flush()
    record_entity_changelog(
        db,
        entity_type="diagram",
        entity_id=clone.id,
        action="created",
        before=None,
        after=diagram_changelog_state(clone),
        user=user,
        request_method=request.method,
        request_path=request.url.path,
    )
    record_entity_changelog(
        db,
        entity_type="diagram_version",
        entity_id=clone_version.id,
        action="created",
        before=None,
        after=_version_to_dict(clone_version),
        user=user,
        request_method=request.method,
        request_path=request.url.path,
    )
    db.commit()
    db.refresh(clone)
    return _diagram_detail(db, clone, user=user)


@router.get("/v1/diagrams/{diagram_ref}")
def get_diagram(
    diagram_ref: str,
    request: Request,
    user: User = Depends(require_authenticated),
    db: Session = Depends(get_db),
):
    diagram = _get_diagram(db, diagram_ref, user, api_token=_via_api_token(request))
    return _diagram_detail(db, diagram, user=user)


@router.patch("/v1/diagrams/{diagram_ref}")
def update_diagram(
    diagram_ref: str,
    payload: DiagramUpdatePayload,
    request: Request,
    user: User = Depends(require_authenticated),
    db: Session = Depends(get_db),
):
    diagram = _get_diagram(db, diagram_ref, user, require_write=True, for_update=True)
    _ensure_lock_allows_write(db, diagram, user)
    before = diagram_changelog_state(diagram)
    if payload.name is not None:
        diagram.name = payload.name.strip()
        diagram.slug = _slugify(diagram.name)
    if payload.description is not None:
        diagram.description = payload.description.strip() or None
    if "folder_id" in payload.model_fields_set:
        diagram.folder = _named_folder(db, payload.folder_id)
    if "visibility" in payload.model_fields_set:
        visibility = _normalize_visibility(payload.visibility)
        if diagram.visibility == "public" and visibility != "public":
            # Withdrawing a diagram from public view retires its public links
            # for good: making it public again issues new ones.
            diagram.public_token = _new_public_token()
        diagram.visibility = visibility
    if payload.api_access is not None and payload.api_access != diagram.api_access:
        # Letting other applications read a diagram is a sharing decision.
        if not _can_manage_sharing(db, diagram, user):
            raise HTTPException(
                status_code=403,
                detail="Only the diagram author or an admin can change API access",
            )
        diagram.api_access = payload.api_access
    if payload.tags is not None:
        diagram.tags = payload.tags
        _ensure_diagram_tags(db, diagram.tags)
    if "header_text" in payload.model_fields_set:
        diagram.header_text = payload.header_text
    if "footer_text" in payload.model_fields_set:
        diagram.footer_text = payload.footer_text
    diagram.updated_by_user_id = user.id
    db.add(diagram)
    db.flush()
    record_entity_changelog(
        db,
        entity_type="diagram",
        entity_id=diagram.id,
        action="updated",
        before=before,
        after=diagram_changelog_state(diagram),
        user=user,
        request_method=request.method,
        request_path=request.url.path,
    )
    db.commit()
    db.refresh(diagram)
    return _diagram_detail(db, diagram, user=user)


@router.delete("/v1/diagrams/{diagram_ref}")
def delete_diagram(
    diagram_ref: str,
    request: Request,
    user: User = Depends(require_authenticated),
    db: Session = Depends(get_db),
):
    diagram = _get_diagram(db, diagram_ref, user, for_update=True)
    if not _can_delete_diagram(db, diagram, user):
        raise HTTPException(
            status_code=403,
            detail="Only the diagram owner or an admin can delete this diagram",
        )
    before = diagram_changelog_state(diagram)
    did = diagram.id
    db.delete(diagram)
    record_entity_changelog(
        db,
        entity_type="diagram",
        entity_id=did,
        action="deleted",
        before=before,
        after=None,
        user=user,
        request_method=request.method,
        request_path=request.url.path,
    )
    db.commit()
    return {"ok": True}


@router.get("/v1/diagrams/{diagram_ref}/versions")
def list_versions(
    diagram_ref: str,
    user: User = Depends(require_authenticated),
    db: Session = Depends(get_db),
):
    diagram = _get_diagram(db, diagram_ref, user)
    rows = (
        db.query(DiagramVersion)
        .filter(DiagramVersion.diagram_id == diagram.id)
        .order_by(DiagramVersion.version_number.desc())
        .all()
    )
    authors = _version_authors(db, rows)
    return {
        "items": [
            {
                **_version_to_dict(row),
                "created_by_username": authors.get(row.created_by_user_id),
            }
            for row in rows
        ]
    }


def _version_authors(db: Session, rows: list[DiagramVersion]) -> dict:
    """The username of each version's author, in one query."""
    ids = {row.created_by_user_id for row in rows if row.created_by_user_id}
    if not ids:
        return {}
    found = db.query(User.id, User.username).filter(User.id.in_(ids)).all()
    return {user_id: username for user_id, username in found}


@router.get("/v1/diagram-versions/{version_id}")
def get_version(
    version_id: DbId,
    user: User = Depends(require_authenticated),
    db: Session = Depends(get_db),
):
    ver = db.query(DiagramVersion).filter(DiagramVersion.id == version_id).one_or_none()
    if not ver:
        raise HTTPException(status_code=404, detail="Version not found")
    try:
        _get_diagram(db, str(ver.diagram.uuid), user)
    except HTTPException:
        # A version of a diagram the reader cannot see answers as one that
        # does not exist.
        raise HTTPException(status_code=404, detail="Version not found") from None
    return {
        **_version_to_dict(ver, include_xml=True),
        "created_by_username": _version_authors(db, [ver]).get(ver.created_by_user_id),
    }


def _ensure_save_is_current(
    db: Session, diagram: Diagram, base_version_number: int | None
) -> None:
    """Refuse (409) a save whose editor started from a version that is no
    longer current, naming the version that replaced it and who saved it.

    Called under the diagram's row lock, so no save lands between the check
    and the new version. The caller may already write the diagram, so the
    answer tells them nothing they could not read."""
    if base_version_number is None:
        return
    current = _current_version(db, diagram)
    if current is None or current.version_number == base_version_number:
        return
    author = (
        db.get(User, current.created_by_user_id) if current.created_by_user_id else None
    )
    raise HTTPException(
        status_code=409,
        detail={
            "message": "A newer version was saved while you were editing",
            "base_version_number": base_version_number,
            "current_version_number": current.version_number,
            "updated_by": author.username if author else None,
            "updated_at": iso_or_none(current.created_at),
        },
    )


@router.post("/v1/diagrams/{diagram_ref}/save")
def save_diagram(
    diagram_ref: str,
    payload: DiagramSavePayload,
    request: Request,
    user: User = Depends(require_authenticated),
    db: Session = Depends(get_db),
):
    # Validation first, outside the row lock.
    peek = _get_diagram(db, diagram_ref, user, require_write=True)
    diagram_type, source_text, svg_xml = _source_for_save(
        payload, peek.diagram_type or "bpmn"
    )
    diagram = _get_diagram(db, diagram_ref, user, require_write=True, for_update=True)
    _ensure_lock_allows_write(db, diagram, user)
    _ensure_save_is_current(db, diagram, payload.base_version_number)
    before = diagram_changelog_state(diagram)
    max_version = (
        db.query(func.max(DiagramVersion.version_number))
        .filter(DiagramVersion.diagram_id == diagram.id)
        .scalar()
        or 0
    )
    ver = DiagramVersion(
        diagram_id=diagram.id,
        version_number=max_version + 1,
        diagram_type=diagram_type,
        source_text=source_text,
        bpmn_xml=source_text,
        **_version_text_columns(diagram_type, source_text),
        svg_xml=svg_xml,
        change_summary=(payload.change_summary or "").strip() or None,
        created_by_user_id=user.id,
    )
    db.add(ver)
    db.flush()
    diagram.current_version_id = ver.id
    diagram.diagram_type = diagram_type
    diagram.updated_by_user_id = user.id
    diagram.updated_at = utc_now_naive()
    db.add(diagram)
    # The saver's draft became this version, in the same transaction: a
    # failed save keeps it.
    db.query(DiagramDraft).filter(
        DiagramDraft.diagram_id == diagram.id, DiagramDraft.user_id == user.id
    ).delete(synchronize_session=False)
    db.flush()
    record_entity_changelog(
        db,
        entity_type="diagram_version",
        entity_id=ver.id,
        action="created",
        before=None,
        after=_version_to_dict(ver),
        user=user,
        request_method=request.method,
        request_path=request.url.path,
    )
    record_entity_changelog(
        db,
        entity_type="diagram",
        entity_id=diagram.id,
        action="updated",
        before=before,
        after=diagram_changelog_state(diagram),
        user=user,
        request_method=request.method,
        request_path=request.url.path,
    )
    db.commit()
    db.refresh(ver)
    return _version_to_dict(ver, include_xml=False)


# The editor takes its lock at the first change and renews it every few
# minutes while someone edits; the allowance covers several open diagrams
# and refuses a flood of lock writes from one account.
LOCK_WRITES_PER_MINUTE = 30


def _take_lock_allowance(user: User) -> None:
    allowed, retry_after = take_rate_limit(
        f"diagram_lock:user:{user.id}",
        max_attempts=LOCK_WRITES_PER_MINUTE,
        window_seconds=60,
    )
    if not allowed:
        raise HTTPException(
            status_code=429,
            detail="Too many lock requests. Try again shortly.",
            headers={"Retry-After": str(retry_after)},
        )


@router.post("/v1/diagrams/{diagram_ref}/lock")
def lock_diagram(
    diagram_ref: str,
    payload: DiagramLockPayload,
    user: User = Depends(require_authenticated),
    db: Session = Depends(get_db),
):
    _take_lock_allowance(user)
    diagram = _get_diagram(db, diagram_ref, user, require_write=True, for_update=True)
    now = utc_now_naive()
    ttl = payload.ttl_seconds or 900
    lock = _active_lock(db, diagram)
    if lock and lock.user_id != user.id:
        raise HTTPException(status_code=423, detail="Diagram is locked by another user")
    if not lock:
        lock = DiagramLock(diagram_id=diagram.id, user_id=user.id)
    lock.locked_at = lock.locked_at or now
    lock.heartbeat_at = now
    lock.expires_at = now + timedelta(seconds=ttl)
    lock.note = (payload.note or "").strip() or None
    db.add(lock)
    db.commit()
    return {
        "ok": True,
        "diagram_id": diagram.id,
        "locked_by_user_id": user.id,
        "expires_at": lock.expires_at,
    }


@router.delete("/v1/diagrams/{diagram_ref}/lock")
def unlock_diagram(
    diagram_ref: str,
    user: User = Depends(require_authenticated),
    db: Session = Depends(get_db),
):
    _take_lock_allowance(user)
    diagram = _get_diagram(db, diagram_ref, user, for_update=True)
    lock = _active_lock(db, diagram)
    if not lock:
        db.commit()
        return {"ok": True, "already_unlocked": True}
    if lock.user_id != user.id and _effective_role(db, user) != "admin":
        raise HTTPException(
            status_code=403,
            detail="Only the locking user or an admin can unlock this diagram",
        )
    db.delete(lock)
    db.commit()
    return {"ok": True}


@router.get("/v1/diagrams/{diagram_ref}/comments")
def list_comments(
    diagram_ref: str,
    user: User = Depends(require_authenticated),
    db: Session = Depends(get_db),
):
    diagram = _get_diagram(db, diagram_ref, user)
    rows = (
        db.query(DiagramComment, User)
        .outerjoin(User, User.id == DiagramComment.user_id)
        .filter(DiagramComment.diagram_id == diagram.id)
        .order_by(DiagramComment.created_at.asc())
        .all()
    )
    return {
        "items": [
            {
                "id": c.id,
                "diagram_id": c.diagram_id,
                "element_id": c.element_id,
                "body": c.body,
                "is_resolved": c.is_resolved,
                "created_at": c.created_at,
                "updated_at": c.updated_at,
                "user_id": c.user_id,
                "username": getattr(u, "username", None),
            }
            for c, u in rows
        ]
    }


@router.post("/v1/diagrams/{diagram_ref}/comments")
def create_comment(
    diagram_ref: str,
    payload: DiagramCommentCreatePayload,
    request: Request,
    user: User = Depends(require_authenticated),
    db: Session = Depends(get_db),
):
    diagram = _get_diagram(db, diagram_ref, user)
    _require_perm(db, user, PERM_DIAGRAM_COMMENT, "Diagram comment")
    row = DiagramComment(
        diagram_id=diagram.id,
        user_id=user.id,
        element_id=(payload.element_id or "").strip() or None,
        body=payload.body.strip(),
    )
    db.add(row)
    db.flush()
    record_entity_changelog(
        db,
        entity_type="diagram_comment",
        entity_id=row.id,
        action="created",
        before=None,
        after={
            "id": row.id,
            "diagram_id": diagram.id,
            "element_id": row.element_id,
            "body": row.body,
        },
        user=user,
        request_method=request.method,
        request_path=request.url.path,
    )
    db.commit()
    db.refresh(row)
    return {
        "id": row.id,
        "diagram_id": row.diagram_id,
        "element_id": row.element_id,
        "body": row.body,
        "is_resolved": row.is_resolved,
        "created_at": row.created_at,
        "updated_at": row.updated_at,
        "user_id": row.user_id,
        "username": user.username,
    }


@router.patch("/v1/comments/{comment_id}")
def update_comment(
    comment_id: DbId,
    payload: DiagramCommentUpdatePayload,
    request: Request,
    user: User = Depends(require_authenticated),
    db: Session = Depends(get_db),
):
    row = db.query(DiagramComment).filter(DiagramComment.id == comment_id).one_or_none()
    if not row:
        raise HTTPException(status_code=404, detail="Comment not found")
    _get_diagram(db, str(row.diagram.uuid), user)
    if row.user_id != user.id and _effective_role(db, user) != "admin":
        raise HTTPException(
            status_code=403,
            detail="Only the comment author or an admin can edit this comment",
        )
    before = {
        "id": row.id,
        "diagram_id": row.diagram_id,
        "element_id": row.element_id,
        "body": row.body,
        "is_resolved": row.is_resolved,
    }
    if payload.body is not None:
        row.body = payload.body.strip()
    if payload.is_resolved is not None:
        row.is_resolved = payload.is_resolved
    db.add(row)
    db.flush()
    after = {
        "id": row.id,
        "diagram_id": row.diagram_id,
        "element_id": row.element_id,
        "body": row.body,
        "is_resolved": row.is_resolved,
    }
    record_entity_changelog(
        db,
        entity_type="diagram_comment",
        entity_id=row.id,
        action="updated",
        before=before,
        after=after,
        user=user,
        request_method=request.method,
        request_path=request.url.path,
    )
    db.commit()
    return after


@router.delete("/v1/comments/{comment_id}")
def delete_comment(
    comment_id: DbId,
    request: Request,
    user: User = Depends(require_authenticated),
    db: Session = Depends(get_db),
):
    row = db.query(DiagramComment).filter(DiagramComment.id == comment_id).one_or_none()
    if not row:
        raise HTTPException(status_code=404, detail="Comment not found")
    _get_diagram(db, str(row.diagram.uuid), user)
    if row.user_id != user.id and _effective_role(db, user) != "admin":
        raise HTTPException(
            status_code=403,
            detail="Only the comment author or an admin can delete this comment",
        )
    before = {
        "id": row.id,
        "diagram_id": row.diagram_id,
        "element_id": row.element_id,
        "body": row.body,
        "is_resolved": row.is_resolved,
    }
    db.delete(row)
    record_entity_changelog(
        db,
        entity_type="diagram_comment",
        entity_id=int(comment_id),
        action="deleted",
        before=before,
        after=None,
        user=user,
        request_method=request.method,
        request_path=request.url.path,
    )
    db.commit()
    return {"ok": True}


@router.get("/v1/diagrams/{diagram_ref}/entity-links")
def list_entity_links(
    diagram_ref: str,
    user: User = Depends(require_authenticated),
    db: Session = Depends(get_db),
):
    diagram = _get_diagram(db, diagram_ref, user)
    return {"items": _entity_links_for_diagram(db, diagram.id)}


def _link_state(row: DiagramEntityLink) -> dict:
    """What an element link's history records."""
    return {
        "id": row.id,
        "diagram_id": row.diagram_id,
        "element_id": row.element_id,
        "entity_type": row.entity_type,
        "entity_ref": row.entity_ref,
        "url": row.url,
    }


def _diagram_for_link_write(db: Session, diagram_ref: str, user: User) -> Diagram:
    """The diagram an element link is made, moved or deleted on, its row taken
    for the change: one rule for the three. The account must be able to change
    the diagram (403), and nobody else may hold its edit lock (423)."""
    diagram = _get_diagram(db, diagram_ref, user, require_write=True, for_update=True)
    _ensure_lock_allows_write(db, diagram, user)
    return diagram


def _entity_link_for_write(
    db: Session, link_id: int, user: User
) -> tuple[DiagramEntityLink, Diagram]:
    """An element link and its diagram, taken for a change. A link that does
    not exist and one on a diagram the account cannot read are the same 404."""
    diagram_uuid = (
        db.query(Diagram.uuid)
        .join(DiagramEntityLink, DiagramEntityLink.diagram_id == Diagram.id)
        .filter(DiagramEntityLink.id == link_id)
        .scalar()
    )
    if diagram_uuid is None:
        raise HTTPException(status_code=404, detail="Entity link not found")
    try:
        diagram = _diagram_for_link_write(db, str(diagram_uuid), user)
    except HTTPException as exc:
        if exc.status_code == 404:
            raise HTTPException(
                status_code=404, detail="Entity link not found"
            ) from None
        raise
    # Read again under the diagram's row: a change that held it first may
    # have moved or deleted the link.
    row = (
        db.query(DiagramEntityLink)
        .filter(
            DiagramEntityLink.id == link_id,
            DiagramEntityLink.diagram_id == diagram.id,
        )
        .populate_existing()
        .one_or_none()
    )
    if row is None:
        raise HTTPException(status_code=404, detail="Entity link not found")
    return row, diagram


@router.post("/v1/diagrams/{diagram_ref}/entity-links")
def create_entity_link(
    diagram_ref: str,
    payload: DiagramEntityLinkPayload,
    request: Request,
    user: User = Depends(require_authenticated),
    db: Session = Depends(get_db),
):
    diagram = _diagram_for_link_write(db, diagram_ref, user)
    label = payload.label.strip()
    row = DiagramEntityLink(
        diagram_id=diagram.id,
        element_id=payload.element_id.strip(),
        entity_type=(payload.entity_type or "link").strip().lower() or "link",
        entity_ref=(payload.entity_ref or str(uuid.uuid4())).strip(),
        label=label,
        url=payload.url,
        metadata_json=payload.metadata,
        created_by_user_id=user.id,
    )
    db.add(row)
    try:
        db.flush()
    except IntegrityError:
        db.rollback()
        raise HTTPException(
            status_code=409, detail="That element already has this link"
        ) from None
    record_entity_changelog(
        db,
        entity_type="diagram_entity_link",
        entity_id=row.id,
        action="created",
        before=None,
        after=_link_state(row),
        user=user,
        request_method=request.method,
        request_path=request.url.path,
    )
    db.commit()
    db.refresh(row)
    return _entity_link_to_dict(row)


@router.patch("/v1/entity-links/{link_id}")
def move_entity_link(
    link_id: DbId,
    payload: DiagramEntityLinkMovePayload,
    request: Request,
    user: User = Depends(require_authenticated),
    db: Session = Depends(get_db),
):
    """Moves an element link to another element of its diagram: a link whose
    element has gone from the drawing (removed, renamed, or never saved) is
    attached again."""
    row, _ = _entity_link_for_write(db, link_id, user)
    before = _link_state(row)
    row.element_id = payload.element_id
    try:
        db.flush()
    except IntegrityError:
        db.rollback()
        raise HTTPException(
            status_code=409, detail="That element already has this link"
        ) from None
    record_entity_changelog(
        db,
        entity_type="diagram_entity_link",
        entity_id=row.id,
        action="updated",
        before=before,
        after=_link_state(row),
        user=user,
        request_method=request.method,
        request_path=request.url.path,
    )
    db.commit()
    db.refresh(row)
    return _entity_link_to_dict(row)


@router.delete("/v1/entity-links/{link_id}")
def delete_entity_link(
    link_id: DbId,
    request: Request,
    user: User = Depends(require_authenticated),
    db: Session = Depends(get_db),
):
    row, _ = _entity_link_for_write(db, link_id, user)
    before = _link_state(row)
    db.delete(row)
    record_entity_changelog(
        db,
        entity_type="diagram_entity_link",
        entity_id=int(link_id),
        action="deleted",
        before=before,
        after=None,
        user=user,
        request_method=request.method,
        request_path=request.url.path,
    )
    db.commit()
    return {"ok": True}


@router.get("/v1/diagrams/{diagram_ref}/metadata-links")
def list_metadata_links(
    diagram_ref: str,
    user: User = Depends(require_authenticated),
    db: Session = Depends(get_db),
):
    diagram = _get_diagram(db, diagram_ref, user)
    return {"items": _metadata_links_for_diagram(db, diagram.id)}


@router.post("/v1/diagrams/{diagram_ref}/metadata-links")
def create_metadata_link(
    diagram_ref: str,
    payload: DiagramMetadataLinkPayload,
    request: Request,
    user: User = Depends(require_authenticated),
    db: Session = Depends(get_db),
):
    diagram = _get_diagram(db, diagram_ref, user, require_write=True)
    row = DiagramMetadataLink(
        diagram_id=diagram.id,
        label=payload.label.strip(),
        url=payload.url,
        notes=(payload.notes or "").strip() or None,
        created_by_user_id=user.id,
    )
    db.add(row)
    db.flush()
    record_entity_changelog(
        db,
        entity_type="diagram_metadata_link",
        entity_id=row.id,
        action="created",
        before=None,
        after=_metadata_link_to_dict(row),
        user=user,
        request_method=request.method,
        request_path=request.url.path,
    )
    db.commit()
    db.refresh(row)
    return _metadata_link_to_dict(row)


@router.delete("/v1/metadata-links/{link_id}")
def delete_metadata_link(
    link_id: DbId,
    request: Request,
    user: User = Depends(require_authenticated),
    db: Session = Depends(get_db),
):
    row = (
        db.query(DiagramMetadataLink)
        .filter(DiagramMetadataLink.id == link_id)
        .one_or_none()
    )
    if not row:
        raise HTTPException(status_code=404, detail="Metadata link not found")
    _get_diagram(db, str(row.diagram.uuid), user, require_write=True)
    before = _metadata_link_to_dict(row)
    db.delete(row)
    record_entity_changelog(
        db,
        entity_type="diagram_metadata_link",
        entity_id=int(link_id),
        action="deleted",
        before=before,
        after=None,
        user=user,
        request_method=request.method,
        request_path=request.url.path,
    )
    db.commit()
    return {"ok": True}


@router.get("/v1/diagrams/{diagram_ref}/shares")
def list_diagram_shares(
    diagram_ref: str,
    user: User = Depends(require_authenticated),
    db: Session = Depends(get_db),
):
    diagram = _get_diagram(db, diagram_ref, user)
    rows = (
        db.query(DiagramShare)
        .filter(DiagramShare.diagram_id == diagram.id)
        .order_by(DiagramShare.updated_at.desc())
        .all()
    )
    can_manage = _can_manage_sharing(db, diagram, user)
    return {
        "can_manage": can_manage,
        "owner_user_id": diagram.created_by_user_id,
        "items": [_share_to_dict(row, with_email=can_manage) for row in rows],
    }


@router.post("/v1/diagrams/{diagram_ref}/shares")
def share_diagram(
    diagram_ref: str,
    payload: DiagramSharePayload,
    request: Request,
    user: User = Depends(require_authenticated),
    db: Session = Depends(get_db),
):
    diagram = _get_diagram(db, diagram_ref, user, for_update=True)
    if not _can_manage_sharing(db, diagram, user):
        raise HTTPException(
            status_code=403,
            detail="Only the diagram author or an admin can manage sharing",
        )
    target = _resolve_share_user(db, payload.identifier)
    if target.id == diagram.created_by_user_id:
        raise HTTPException(
            status_code=400, detail="The author already owns this diagram"
        )
    row = (
        db.query(DiagramShare)
        .filter(
            DiagramShare.diagram_id == diagram.id, DiagramShare.user_id == target.id
        )
        .one_or_none()
    )
    if not row:
        row = DiagramShare(
            diagram_id=diagram.id,
            user_id=target.id,
            created_by_user_id=user.id,
        )
    row.role = payload.role
    db.add(row)
    db.flush()
    if payload.notify and target.email:
        # Queued in this transaction: the notice goes out only if the share
        # is saved, and the request never waits on a mail server.
        send_diagram_share_email(
            db=db,
            user_id=target.id,
            to_email=target.email,
            diagram_name=diagram.name,
            shared_by=user.username,
            diagram_url=_absolute_url(f"/diagram.html?id={diagram.uuid}"),
            role=row.role,
        )
    record_entity_changelog(
        db,
        entity_type="diagram_share",
        entity_id=row.id,
        action="updated",
        before=None,
        after=_share_to_dict(row, with_email=True),
        user=user,
        request_method=request.method,
        request_path=request.url.path,
    )
    db.commit()
    db.refresh(row)
    return _share_to_dict(row, with_email=True)


@router.delete("/v1/diagram-shares/{share_id}")
def delete_diagram_share(
    share_id: DbId,
    request: Request,
    user: User = Depends(require_authenticated),
    db: Session = Depends(get_db),
):
    row = db.query(DiagramShare).filter(DiagramShare.id == share_id).one_or_none()
    if not row:
        raise HTTPException(status_code=404, detail="Share not found")
    diagram = _get_diagram(db, str(row.diagram.uuid), user)
    if not _can_manage_sharing(db, diagram, user):
        raise HTTPException(
            status_code=403,
            detail="Only the diagram author or an admin can manage sharing",
        )
    before = _share_to_dict(row, with_email=True)
    db.delete(row)
    record_entity_changelog(
        db,
        entity_type="diagram_share",
        entity_id=int(share_id),
        action="deleted",
        before=before,
        after=None,
        user=user,
        request_method=request.method,
        request_path=request.url.path,
    )
    db.commit()
    return {"ok": True}


@router.post(
    "/v1/diagrams/{diagram_ref}/export/google-drive",
    dependencies=[Depends(require_feature("google_drive_export"))],
)
def export_google_drive(
    diagram_ref: str,
    payload: GoogleDriveExportPayload,
    request: Request,
    user: User = Depends(require_authenticated),
    db: Session = Depends(get_db),
):
    """Send one export of a readable diagram to the installation's Drive folder.

    Source and SVG are taken from the stored version, never from the request.
    PNG, JPEG and PDF are drawn by the browser, so their bytes are checked
    against the format's signature and size. The folder and the file's name
    come from configuration and the diagram, never from the request.
    """
    _require_perm(db, user, PERM_DIAGRAM_EXPORT, "Diagram export")
    diagram = _get_diagram(db, diagram_ref, user)
    if not google_drive.configured():
        raise HTTPException(
            status_code=503, detail="Google Drive export is not configured."
        )
    fmt = google_drive.FORMATS[payload.format]
    ver = _current_version(db, diagram)
    if payload.format == "source":
        source, extension, _ = _source_file(diagram, ver)
        content = source.encode("utf-8")
    elif payload.format == "svg":
        if not ver or not ver.svg_xml:
            raise HTTPException(
                status_code=404, detail="No SVG export stored for this diagram"
            )
        content, extension = ver.svg_xml.encode("utf-8"), "svg"
    else:
        try:
            content = base64.b64decode(payload.content_base64 or "", validate=True)
        except (binascii.Error, ValueError):
            raise HTTPException(
                status_code=400, detail="Export content is not valid base64"
            ) from None
        if len(content) > google_drive.MAX_EXPORT_BYTES:
            raise HTTPException(status_code=413, detail="Export is too large")
        if not content.startswith(fmt.magic):
            raise HTTPException(
                status_code=400, detail=f"Export content is not a {fmt.extension} file"
            )
        extension = fmt.extension
    # The request's session holds no transaction across the upload.
    db.commit()
    allowed, retry_after = take_rate_limit(
        f"google_drive_export:user:{user.id}",
        max_attempts=settings.google_drive_exports_per_hour,
        window_seconds=3600,
    )
    if not allowed:
        raise HTTPException(
            status_code=429,
            detail="Google Drive export limit reached. Try again later.",
            headers={"Retry-After": str(retry_after)},
        )
    name = f"{_slugify(diagram.name)}-v{ver.version_number if ver else 1}.{extension}"
    try:
        created = google_drive.upload(name=name, fmt=fmt, content=content)
    except google_drive.GoogleDriveExportError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from None
    record_entity_changelog(
        db,
        entity_type="diagram",
        entity_id=diagram.id,
        action="exported",
        before=None,
        after={
            "name": diagram.name,
            "export_format": payload.format,
            "google_drive_file_id": created["id"],
        },
        user=user,
        request_method=request.method,
        request_path=request.url.path,
    )
    db.commit()
    return created


@router.get("/v1/diagrams/{diagram_ref}/changelog")
def diagram_changelog(
    diagram_ref: str,
    user: User = Depends(require_authenticated),
    db: Session = Depends(get_db),
):
    diagram = _get_diagram(db, diagram_ref, user)
    return list_entity_changelogs(
        db, entity_type="diagram", entity_id=diagram.id, limit=100
    )


@router.get(
    "/v1/public/diagrams/{diagram_uuid}/{public_token}",
    dependencies=[Depends(require_feature("public_diagrams"))],
)
def public_diagram_json(
    diagram_uuid: str, public_token: str, db: Session = Depends(get_db)
):
    return _public_diagram_detail(
        db, _get_public_diagram(db, diagram_uuid, public_token)
    )


@router.get(
    "/v1/public/diagrams/{diagram_uuid}/{public_token}/source",
    dependencies=[Depends(require_feature("public_diagrams"))],
)
def public_diagram_source(
    diagram_uuid: str, public_token: str, db: Session = Depends(get_db)
):
    diagram = _get_public_diagram(db, diagram_uuid, public_token)
    return _source_download(diagram, _current_version(db, diagram))


@router.get(
    "/v1/public/diagrams/{diagram_uuid}/{public_token}/svg",
    dependencies=[Depends(require_feature("public_diagrams"))],
)
def public_diagram_svg(
    diagram_uuid: str, public_token: str, db: Session = Depends(get_db)
):
    diagram = _get_public_diagram(db, diagram_uuid, public_token)
    return _svg_download(diagram, _current_version(db, diagram))


@router.get("/v1/diagrams/{diagram_ref}/export/{fmt}")
def export_diagram(
    diagram_ref: str,
    fmt: str,
    user: User = Depends(require_authenticated),
    db: Session = Depends(get_db),
):
    _require_perm(db, user, PERM_DIAGRAM_EXPORT, "Diagram export")
    diagram = _get_diagram(db, diagram_ref, user)
    ver = _current_version(db, diagram)
    fmt = fmt.lower().strip()
    if fmt in {"bpmn", "sequence", "txt", "source", "drawio"}:
        return _source_download(diagram, ver)
    if fmt == "svg":
        return _svg_download(diagram, ver)
    raise HTTPException(
        status_code=400,
        detail="Server-side export supports source and svg. PNG/JPG/PDF are exported by the browser UI.",
    )
