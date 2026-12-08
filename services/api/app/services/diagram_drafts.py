"""Retention of personal drafts (app.db.models.DiagramDraft).

A draft no one has touched for DRAFT_RETENTION_DAYS is abandoned work; the
maintenance sweep removes it, at most SWEEP_BATCHES batches of SWEEP_BATCH
rows a run.
"""

from __future__ import annotations

from datetime import datetime, timedelta

from sqlalchemy.orm import Session

from app.db.models import DiagramDraft
from app.services.sweeps import remove_in_batches

DRAFT_RETENTION_DAYS = 90
SWEEP_BATCH = 1_000
SWEEP_BATCHES = 20


def remove_stale(db: Session, now: datetime) -> tuple[int, bool]:
    """Delete drafts untouched for DRAFT_RETENTION_DAYS. Returns how many
    went and whether more remain."""
    return remove_in_batches(
        db,
        DiagramDraft,
        DiagramDraft.updated_at <= now - timedelta(days=DRAFT_RETENTION_DAYS),
        batch=SWEEP_BATCH,
        batches=SWEEP_BATCHES,
    )
