"""Bounded deletion for the maintenance sweep (app.tasks.maintenance).

The one home of MIDENA's batch loop: rows matching a condition are deleted
a batch at a time, each batch in its own short transaction, so no sweep
holds locks or a transaction open for long, and a backlog larger than one
run goes over the next runs.
"""

from __future__ import annotations

from typing import Any

from sqlalchemy.orm import Session


def remove_in_batches(
    db: Session, model: Any, *criteria: Any, batch: int, batches: int
) -> tuple[int, bool]:
    """Delete ``model`` rows matching ``criteria``, at most ``batches``
    batches of ``batch`` rows, each committed. Returns how many went and
    whether more remain."""
    removed = 0
    for _ in range(batches):
        chosen = db.query(model.id).filter(*criteria).limit(batch).subquery()
        count = (
            db.query(model)
            .filter(model.id.in_(db.query(chosen.c.id)))
            .delete(synchronize_session=False)
        )
        db.commit()
        removed += count
        if count < batch:
            return removed, False
    return removed, True
