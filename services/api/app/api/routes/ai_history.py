"""The AI history: each account's own requests to the AI provider, and the
administrators' review of everyone's (app.services.ai_history).

An account reads and deletes only its own records; any other id answers 404.
Administrators read every record and the retention period, and change only
the retention period: no route deletes or changes another account's record.
The audit trail records every read, an administrator's included.

These routes answer whether or not AI generation is switched on, so requests
made while it was on stay reviewable after it is switched off, and their
owners can still delete them.
"""

from __future__ import annotations

from fastapi import Depends, Query
from mosp.api.routing import Router
from mosp.security.auth import require_admin, require_authenticated
from sqlalchemy.orm import Session

from app.api.deps import PageOffset
from app.api.payloads import AiHistoryRetentionPayload
from app.api.routes.diagrams import _diagram_query_for_user
from app.db.models import User
from app.db.session import get_db
from app.services import ai_history

router = Router()


@router.get("/v1/me/ai-history")
def my_ai_history(
    offset: PageOffset = 0,
    user: User = Depends(require_authenticated),
    db: Session = Depends(get_db),
):
    return ai_history.listing(
        db, user=user, readable=_diagram_query_for_user(db, user), offset=offset
    )


@router.get("/v1/me/ai-history/{request_id}")
def my_ai_request(
    request_id: str,
    user: User = Depends(require_authenticated),
    db: Session = Depends(get_db),
):
    return ai_history.view(
        db,
        user=user,
        request_id=request_id,
        readable=_diagram_query_for_user(db, user),
    )


@router.delete("/v1/me/ai-history/{request_id}")
def delete_my_ai_request(
    request_id: str,
    user: User = Depends(require_authenticated),
    db: Session = Depends(get_db),
):
    return ai_history.delete(db, user=user, request_id=request_id)


@router.get("/v1/admin/ai-history")
def every_ai_request(
    username: str = Query("", max_length=128),
    offset: PageOffset = 0,
    user: User = Depends(require_admin),
    db: Session = Depends(get_db),
):
    return ai_history.everyone(
        db,
        username=username,
        readable=_diagram_query_for_user(db, user),
        offset=offset,
    )


@router.get("/v1/admin/ai-history/{request_id}")
def review_ai_request(
    request_id: str,
    user: User = Depends(require_admin),
    db: Session = Depends(get_db),
):
    return ai_history.review(
        db, request_id=request_id, readable=_diagram_query_for_user(db, user)
    )


@router.get("/v1/admin/ai-history-retention")
def ai_history_retention(
    _: User = Depends(require_admin), db: Session = Depends(get_db)
):
    return ai_history.retention(db)


@router.put("/v1/admin/ai-history-retention")
def set_ai_history_retention(
    payload: AiHistoryRetentionPayload,
    user: User = Depends(require_admin),
    db: Session = Depends(get_db),
):
    return ai_history.set_retention(db, user=user, days=payload.retention_days)
