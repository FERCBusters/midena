"""Diagram templates: starting points for new diagrams, managed by each
installation (DiagramTemplate).

Every signed-in account lists and reads templates, and creates diagrams from
them (POST /v1/diagrams with template_id, which copies the template into
version 1). Adding, renaming, describing and deleting templates needs
template.manage; administrators hold every permission.

A template is added from source of one type, or copied from the current
version of a diagram its maker may read under the diagram read rule (any
other diagram answers 404, as the diagram itself would). Either way the
source passes the validators diagram creation uses, and a copied preview SVG
is rebuilt by sanitise_svg before it is stored. Templates are named by UUID.
"""

from __future__ import annotations

from typing import Annotated

from fastapi import Depends, HTTPException, Query, Request
from mosp.api.routing import Router
from mosp.core.datetime_utils import iso_or_none
from mosp.core.identifiers import try_uuid
from mosp.security.auth import require_authenticated
from mosp.services.text import clean_text
from sqlalchemy.orm import Session

from app.api.deps import PageLimit, PageOffset
from app.api.payloads import (
    MAX_TEMPLATE_DESCRIPTION_CHARS,
    MAX_TEMPLATE_NAME_CHARS,
    TemplateCreatePayload,
    TemplateUpdatePayload,
)
from app.api.routes.diagrams import (
    _current_version,
    _get_diagram,
    _normalize_diagram_type,
    _require_perm,
    _validate_source,
    _validate_svg_xml,
    _version_source,
)
from app.db.models import DiagramTemplate, User
from app.db.session import get_db
from app.security.permissions import PERM_TEMPLATE_MANAGE
from app.services.entity_changelog import (
    TEMPLATE_CHANGELOG_ID,
    record_entity_changelog,
    template_changelog_state,
)

router = Router()


def _template_summary(row: DiagramTemplate) -> dict:
    return {
        "id": str(row.id),
        "name": row.name,
        "description": row.description,
        "diagram_type": row.diagram_type,
        "has_preview": bool(row.svg_xml),
        "updated_at": iso_or_none(row.updated_at),
    }


def _template_detail(row: DiagramTemplate) -> dict:
    return {
        **_template_summary(row),
        "source_text": row.source_text,
        "svg_xml": row.svg_xml,
        "created_at": iso_or_none(row.created_at),
    }


def _routed_template(db: Session, template_id: str) -> DiagramTemplate:
    """The template a path names by its UUID, in its one spelling."""
    parsed = try_uuid(template_id)
    row = db.get(DiagramTemplate, parsed) if parsed is not None else None
    if row is None:
        raise HTTPException(status_code=404, detail="Template not found")
    return row


def _name(value: str) -> str:
    return clean_text(
        value,
        max_len=MAX_TEMPLATE_NAME_CHARS,
        required=True,
        label="Template name",
        single_line=True,
    )


def _description(value: str | None) -> str | None:
    return (
        clean_text(
            value,
            max_len=MAX_TEMPLATE_DESCRIPTION_CHARS,
            label="Template description",
        )
        or None
    )


def _record(
    db: Session,
    request: Request,
    user: User,
    action: str,
    before: dict | None,
    after: dict | None,
) -> None:
    record_entity_changelog(
        db,
        entity_type="diagram_template",
        entity_id=TEMPLATE_CHANGELOG_ID,
        action=action,
        before=before,
        after=after,
        user=user,
        request_method=request.method,
        request_path=request.url.path,
    )


@router.get("/v1/templates")
def list_templates(
    diagram_type: Annotated[str | None, Query(max_length=32)] = None,
    limit: PageLimit = 200,
    offset: PageOffset = 0,
    _: User = Depends(require_authenticated),
    db: Session = Depends(get_db),
):
    qry = db.query(DiagramTemplate)
    if diagram_type:
        qry = qry.filter(
            DiagramTemplate.diagram_type == _normalize_diagram_type(diagram_type)
        )
    total = qry.order_by(None).count()
    rows = (
        qry.order_by(DiagramTemplate.name.asc(), DiagramTemplate.id.asc())
        .limit(limit)
        .offset(offset)
        .all()
    )
    return {
        "total": total,
        "limit": limit,
        "offset": offset,
        "items": [_template_summary(row) for row in rows],
    }


@router.get("/v1/templates/{template_id}")
def get_template(
    template_id: str,
    _: User = Depends(require_authenticated),
    db: Session = Depends(get_db),
):
    return _template_detail(_routed_template(db, template_id))


@router.post("/v1/templates")
def create_template(
    payload: TemplateCreatePayload,
    request: Request,
    user: User = Depends(require_authenticated),
    db: Session = Depends(get_db),
):
    _require_perm(db, user, PERM_TEMPLATE_MANAGE, "Template management")
    name = _name(payload.name)
    description = _description(payload.description)
    svg_xml = None
    if payload.diagram_ref is not None:
        if payload.diagram_type is not None or payload.source_text is not None:
            raise HTTPException(
                status_code=400,
                detail="Copy a diagram or give the template's source, not both",
            )
        # The read rule of the diagram itself: one the maker cannot read
        # answers 404, as it would anywhere else.
        diagram = _get_diagram(db, payload.diagram_ref, user)
        version = _current_version(db, diagram)
        diagram_type = _normalize_diagram_type(
            (version.diagram_type if version else None) or diagram.diagram_type
        )
        source = _version_source(version, diagram_type)
        svg_xml = _validate_svg_xml(version.svg_xml if version else None)
    elif payload.diagram_type is not None and payload.source_text is not None:
        diagram_type, source = payload.diagram_type, payload.source_text
    else:
        raise HTTPException(
            status_code=400,
            detail="Name a diagram to copy, or give a diagram type and its source",
        )
    row = DiagramTemplate(
        name=name,
        description=description,
        diagram_type=diagram_type,
        source_text=_validate_source(diagram_type, source),
        svg_xml=svg_xml,
        created_by_user_id=user.id,
    )
    db.add(row)
    db.flush()
    _record(db, request, user, "created", None, template_changelog_state(row))
    db.commit()
    db.refresh(row)
    return _template_detail(row)


@router.patch("/v1/templates/{template_id}")
def update_template(
    template_id: str,
    payload: TemplateUpdatePayload,
    request: Request,
    user: User = Depends(require_authenticated),
    db: Session = Depends(get_db),
):
    _require_perm(db, user, PERM_TEMPLATE_MANAGE, "Template management")
    row = _routed_template(db, template_id)
    before = template_changelog_state(row)
    if payload.name is not None:
        row.name = _name(payload.name)
    if "description" in payload.model_fields_set:
        row.description = _description(payload.description)
    db.flush()
    _record(db, request, user, "updated", before, template_changelog_state(row))
    db.commit()
    db.refresh(row)
    return _template_detail(row)


@router.delete("/v1/templates/{template_id}")
def delete_template(
    template_id: str,
    request: Request,
    user: User = Depends(require_authenticated),
    db: Session = Depends(get_db),
):
    """Delete a template. Diagrams made from it keep their copy."""
    _require_perm(db, user, PERM_TEMPLATE_MANAGE, "Template management")
    row = _routed_template(db, template_id)
    before = template_changelog_state(row)
    db.delete(row)
    _record(db, request, user, "deleted", before, None)
    db.commit()
    return {"ok": True}
