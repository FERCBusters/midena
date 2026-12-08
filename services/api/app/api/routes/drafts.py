"""Personal drafts: each person's unsaved work on a diagram (DiagramDraft).

The editor autosaves its content here while someone works, and saving a
version (POST /v1/diagrams/{uuid}/save) removes the saver's draft in the same
transaction. A draft is its author's alone: every query names the signed-in
account as well as the diagram, so no other account, administrators
included, reads or removes it through any route.

- Reading a draft needs write access to its diagram now: a draft holds
  diagram content, so one whose author has lost write access answers 404,
  as one that does not exist does.
- Writing a draft is a change to the diagram's working state: it needs
  write access as a save does, honours the diagram's lock, takes its row
  lock, and passes the same validators and size bounds as a save (no SVG is
  drawn for a draft). Writes draw on a per-account allowance, since the
  browser autosaves.
- Discarding a draft removes only the caller's own row, whatever their
  access now, and answers the same whether or not there was one.
"""

from __future__ import annotations

from fastapi import Depends, HTTPException
from mosp.api.routing import Router
from mosp.core.datetime_utils import iso_or_none, utc_now_naive
from mosp.security.auth import require_authenticated
from sqlalchemy import func
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Session

from app.api.payloads import DiagramDraftPayload
from app.api.routes.diagrams import (
    _can_write_diagram,
    _current_version,
    _ensure_lock_allows_write,
    _get_diagram,
    _parse_diagram_uuid,
    _validate_source,
    take_rate_limit,
)
from app.db.models import Diagram, DiagramDraft, DiagramVersion, User
from app.db.session import get_db

router = Router()

# The browser autosaves at most every two seconds while someone types; the
# allowance leaves room for several open diagrams and refuses a flood.
DRAFT_WRITES_PER_MINUTE = 120

_NOT_FOUND = "Draft not found"


def _draft_to_dict(row: DiagramDraft) -> dict:
    return {
        "diagram_type": row.diagram_type,
        "base_version_number": row.base_version_number,
        "updated_at": iso_or_none(row.updated_at),
    }


@router.get("/v1/diagrams/{diagram_ref}/draft")
def get_draft(
    diagram_ref: str,
    user: User = Depends(require_authenticated),
    db: Session = Depends(get_db),
):
    diagram = _get_diagram(db, diagram_ref, user)
    if not _can_write_diagram(db, diagram, user):
        raise HTTPException(status_code=404, detail=_NOT_FOUND)
    row = (
        db.query(DiagramDraft)
        .filter(DiagramDraft.diagram_id == diagram.id, DiagramDraft.user_id == user.id)
        .one_or_none()
    )
    if row is None:
        raise HTTPException(status_code=404, detail=_NOT_FOUND)
    current = _current_version(db, diagram)
    return {
        **_draft_to_dict(row),
        "source_text": row.source_text,
        "current_version_number": current.version_number if current else None,
    }


@router.put("/v1/diagrams/{diagram_ref}/draft")
def save_draft(
    diagram_ref: str,
    payload: DiagramDraftPayload,
    user: User = Depends(require_authenticated),
    db: Session = Depends(get_db),
):
    allowed, retry_after = take_rate_limit(
        f"diagram_draft:user:{user.id}",
        max_attempts=DRAFT_WRITES_PER_MINUTE,
        window_seconds=60,
    )
    if not allowed:
        raise HTTPException(
            status_code=429,
            detail="Too many draft saves. Try again shortly.",
            headers={"Retry-After": str(retry_after)},
        )
    # Validation first, outside the row lock, as a save does.
    _get_diagram(db, diagram_ref, user, require_write=True)
    source_text = _validate_source(payload.diagram_type, payload.source_text)
    diagram = _get_diagram(db, diagram_ref, user, require_write=True, for_update=True)
    _ensure_lock_allows_write(db, diagram, user)
    newest = (
        db.query(func.max(DiagramVersion.version_number))
        .filter(DiagramVersion.diagram_id == diagram.id)
        .scalar()
        or 0
    )
    if payload.base_version_number > newest:
        raise HTTPException(
            status_code=400, detail="The draft names a version this diagram lacks"
        )
    now = utc_now_naive()
    values = {
        "base_version_number": payload.base_version_number,
        "diagram_type": payload.diagram_type,
        "source_text": source_text,
        "updated_at": now,
    }
    db.execute(
        insert(DiagramDraft)
        .values(diagram_id=diagram.id, user_id=user.id, **values)
        .on_conflict_do_update(constraint="uq_diagram_draft_user", set_=values)
    )
    db.commit()
    return {
        "diagram_type": payload.diagram_type,
        "base_version_number": payload.base_version_number,
        "updated_at": iso_or_none(now),
    }


@router.delete("/v1/diagrams/{diagram_ref}/draft")
def discard_draft(
    diagram_ref: str,
    user: User = Depends(require_authenticated),
    db: Session = Depends(get_db),
):
    diagram_ids = db.query(Diagram.id).filter(
        Diagram.uuid == _parse_diagram_uuid(diagram_ref)
    )
    db.query(DiagramDraft).filter(
        DiagramDraft.user_id == user.id, DiagramDraft.diagram_id.in_(diagram_ids)
    ).delete(synchronize_session=False)
    db.commit()
    return {"ok": True}
