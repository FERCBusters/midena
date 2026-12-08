"""The AI history: what MIDENA sent to the AI provider and what came back.

Every request for AI generation that reaches the provider is recorded once,
in its own short transaction after the provider answers or fails
(``record``): the prompt, the earlier chat turns and the diagram source sent,
the code returned (or what the model wrote when MIDENA refused it), the model,
the outcome and MIDENA's own message for a refusal. A provider's error body
is never kept.

Only a record's owner reads it through ``listing`` and ``view`` and deletes it
(``delete``); every lookup names the owner as well as the id, so anyone
else's record answers 404. Administrators read every record (``everyone``,
``review``) and change none; the retention period they set
(``set_retention``) decides when ``remove_expired`` deletes them. A record
names its diagram only to a reader who may read that diagram now; from an
owner who no longer may, what came from the diagram (the source sent, the
answer and the model's earlier turns) is withheld.

Every text is stored as ``plain`` text: it is storable in PostgreSQL, holds
no control characters or characters that draw as nothing (bidirectional
overrides, zero-width spaces, tag characters), so a reviewer sees everything
a model was sent, and it is clipped with a mark.
"""

from __future__ import annotations

import uuid
from datetime import datetime, timedelta
from typing import Any

from mosp.core.datetime_utils import iso_or_none, utc_now_naive
from mosp.core.identifiers import try_uuid
from mosp.security.redaction import storable_text
from mosp.services.errors import DomainError
from sqlalchemy.orm import Query, Session, load_only

from app.db.models import AiHistorySettings, AiRequest, Diagram, User
from app.services.sweeps import remove_in_batches

# --- Limits -----------------------------------------------------------------------

MAX_PROMPT_CHARS = 8_000
MAX_MESSAGE_CHARS = 8_000
MAX_MESSAGES = 40
# The provider is sent at most SENT_SOURCE_CHARS (12,000) of the source.
MAX_SOURCE_CHARS = 12_000
MAX_ANSWER_CHARS = 20_000
MAX_DETAIL_CHARS = 300
MAX_MODEL_CHARS = 200
# A listing shows the start of each prompt.
LISTED_PROMPT_CHARS = 200
PAGE = 50
# The sweep deletes at most SWEEP_BATCHES batches of SWEEP_BATCH rows a run;
# a larger backlog goes over the next runs.
SWEEP_BATCH = 1_000
SWEEP_BATCHES = 20

OUTCOMES = ("ok", "refused", "failed")
TRUNCATED = " [truncated]"
ELLIPSIS = "…"
WITHHELD = "Withheld: this came from a diagram you can no longer read."

# Control characters other than tab and line feed (C1 and DEL included), and
# characters that draw as nothing yet change what is shown or hide text a
# model reads: the Arabic letter mark, zero-width space, the directional
# marks, embeddings, overrides and isolates, the invisible operators, the
# byte order mark and the tag characters. Zero-width joiners stay: emoji
# sequences need them.
_HIDDEN: dict[int, None] = {
    **{code: None for code in range(32) if code not in (9, 10)},
    **{code: None for code in range(0x7F, 0xA0)},
    0x061C: None,
    0x200B: None,
    0x200E: None,
    0x200F: None,
    **{code: None for code in range(0x202A, 0x202F)},
    **{code: None for code in range(0x2060, 0x2065)},
    **{code: None for code in range(0x2066, 0x206A)},
    0xFEFF: None,
    **{code: None for code in range(0xE0000, 0xE0080)},
}


def _clip(text: str, limit: int, mark: str) -> str:
    """``text``, or its start and ``mark`` within ``limit`` characters."""
    return text if len(text) <= limit else text[: limit - len(mark)] + mark


def plain(value: str, limit: int) -> str:
    """``value`` as the AI history stores and shows it: storable, without
    hidden characters, and at most ``limit`` characters with a truncation
    mark. Linear in the text's length.

    Lone surrogates are joined or replaced before hidden characters are
    removed, so no pair split by one can join into a tag character later.
    """
    text = storable_text(value).replace("\r\n", "\n").translate(_HIDDEN)
    return _clip(text, limit, TRUNCATED)


def _optional(value: str | None, limit: int) -> str | None:
    return None if value is None else plain(value, limit)


# --- Recording ----------------------------------------------------------------------


def _prompt_and_earlier(turns: list[dict[str, str]]) -> tuple[str, list[dict]]:
    """The prompt (the last turn, when it is the user's) and the turns before
    it, the latest MAX_MESSAGES of them."""
    earlier = list(turns)
    prompt = (
        earlier.pop()["content"] if earlier and earlier[-1]["role"] == "user" else ""
    )
    return plain(prompt, MAX_PROMPT_CHARS), [
        {"role": turn["role"], "content": plain(turn["content"], MAX_MESSAGE_CHARS)}
        for turn in earlier[-MAX_MESSAGES:]
    ]


def record(
    db: Session,
    *,
    user_id: uuid.UUID,
    diagram_id: int | None,
    diagram_type: str,
    turns: list[dict[str, str]],
    current_source: str | None,
    model: str,
    outcome: str,
    duration_ms: int,
    answer: str | None = None,
    detail: str | None = None,
    tokens: int | None = None,
) -> None:
    """Record one request that reached the provider, and commit it.

    ``turns`` are the chat turns as the provider was sent them
    (app.services.diagram_ai.sent_turns); ``detail`` is MIDENA's own message.
    The session holds no transaction before this: the provider was asked
    outside one.
    """
    if outcome not in OUTCOMES:
        raise ValueError(f"Unknown AI request outcome: {outcome}")
    if diagram_id is not None:
        # The diagram may have been deleted while the provider worked. Its row
        # is held until this record commits, so it cannot go in between.
        diagram_id = (
            db.query(Diagram.id)
            .filter(Diagram.id == diagram_id)
            .with_for_update(key_share=True)
            .scalar()
        )
    prompt, earlier = _prompt_and_earlier(turns)
    db.add(
        AiRequest(
            user_id=user_id,
            diagram_id=diagram_id,
            diagram_type=diagram_type,
            prompt=prompt,
            earlier_messages=earlier,
            current_source=_optional(current_source, MAX_SOURCE_CHARS),
            answer=_optional(answer, MAX_ANSWER_CHARS),
            model=plain(model, MAX_MODEL_CHARS),
            outcome=outcome,
            detail=_optional(detail, MAX_DETAIL_CHARS),
            tokens=tokens,
            duration_ms=max(0, duration_ms),
            created_at=utc_now_naive(),
        )
    )
    db.commit()


# --- Reading ------------------------------------------------------------------------

# What a listing loads: never the source, the answer or the earlier turns.
_LISTED = load_only(
    AiRequest.id,
    AiRequest.user_id,
    AiRequest.created_at,
    AiRequest.diagram_id,
    AiRequest.diagram_type,
    AiRequest.prompt,
    AiRequest.outcome,
    AiRequest.model,
)


def _diagrams(readable: Query, rows: list[AiRequest]) -> dict[int, dict[str, str]]:
    """The diagrams the rows name that the reader may read (``readable``, the
    query every diagram read path applies), by id."""
    ids = {row.diagram_id for row in rows if row.diagram_id is not None}
    if not ids:
        return {}
    found = readable.filter(Diagram.id.in_(ids)).with_entities(
        Diagram.id, Diagram.uuid, Diagram.name
    )
    return {item.id: {"uuid": str(item.uuid), "name": item.name} for item in found}


def _summary(row: AiRequest, diagrams: dict[int, dict[str, str]]) -> dict[str, Any]:
    return {
        "id": str(row.id),
        "created_at": iso_or_none(row.created_at),
        "diagram": None if row.diagram_id is None else diagrams.get(row.diagram_id),
        "diagram_type": row.diagram_type,
        "prompt": _clip(row.prompt, LISTED_PROMPT_CHARS, ELLIPSIS),
        "outcome": row.outcome,
        "model": row.model,
    }


def _full(row: AiRequest, diagrams: dict[int, dict[str, str]]) -> dict[str, Any]:
    # The diagram's content and what the model made of it follow the
    # diagram's visibility; the reader's own words stay theirs.
    withheld = row.diagram_id is not None and row.diagram_id not in diagrams
    return {
        **_summary(row, diagrams),
        "prompt": row.prompt,
        "earlier_messages": [
            {**turn, "content": WITHHELD}
            if withheld and turn["role"] != "user"
            else turn
            for turn in row.earlier_messages
        ],
        "current_source": WITHHELD
        if withheld and row.current_source is not None
        else row.current_source,
        "answer": WITHHELD if withheld and row.answer is not None else row.answer,
        "detail": row.detail,
        "tokens": row.tokens,
        "duration_ms": row.duration_ms,
    }


def _page(query: Query, offset: int) -> tuple[int, list]:
    total = query.order_by(None).count()
    rows = (
        query.order_by(AiRequest.created_at.desc(), AiRequest.id)
        .offset(offset)
        .limit(PAGE)
        .all()
    )
    return total, rows


def listing(db: Session, *, user: User, readable: Query, offset: int) -> dict[str, Any]:
    """The account's own requests, newest first, a page at a time."""
    total, rows = _page(
        db.query(AiRequest).options(_LISTED).filter(AiRequest.user_id == user.id),
        offset,
    )
    diagrams = _diagrams(readable, rows)
    return {
        "items": [_summary(row, diagrams) for row in rows],
        "total": total,
        "offset": offset,
        "limit": PAGE,
    }


def _found(row: AiRequest | None) -> AiRequest:
    if row is None:
        raise DomainError(404, "AI request not found")
    return row


def view(
    db: Session, *, user: User, request_id: str, readable: Query
) -> dict[str, Any]:
    """One of the account's own requests in full."""
    row = _found(
        db.query(AiRequest)
        .filter(AiRequest.id == try_uuid(request_id), AiRequest.user_id == user.id)
        .one_or_none()
    )
    return _full(row, _diagrams(readable, [row]))


def delete(db: Session, *, user: User, request_id: str) -> dict[str, bool]:
    """Delete one of the account's own requests; anyone else's is not found."""
    removed = (
        db.query(AiRequest)
        .filter(AiRequest.id == try_uuid(request_id), AiRequest.user_id == user.id)
        .delete(synchronize_session=False)
    )
    db.commit()
    if not removed:
        raise DomainError(404, "AI request not found")
    return {"ok": True}


# --- Administrators' review ---------------------------------------------------------


def everyone(
    db: Session, *, username: str, readable: Query, offset: int
) -> dict[str, Any]:
    """Every account's requests, newest first, for administrators to review;
    ``username`` narrows them to accounts whose name contains it."""
    query = (
        db.query(AiRequest, User.username)
        .options(_LISTED)
        .join(User, User.id == AiRequest.user_id)
    )
    name = username.strip()
    if name:
        query = query.filter(User.username.icontains(name, autoescape=True))
    total, rows = _page(query, offset)
    diagrams = _diagrams(readable, [row for row, _ in rows])
    return {
        "items": [{**_summary(row, diagrams), "owner": owner} for row, owner in rows],
        "total": total,
        "offset": offset,
        "limit": PAGE,
    }


def review(db: Session, *, request_id: str, readable: Query) -> dict[str, Any]:
    """Any account's request in full, read only, for an administrator."""
    found = (
        db.query(AiRequest, User.username)
        .join(User, User.id == AiRequest.user_id)
        .filter(AiRequest.id == try_uuid(request_id))
        .one_or_none()
    )
    if found is None:
        raise DomainError(404, "AI request not found")
    row, owner = found
    return {**_full(row, _diagrams(readable, [row])), "owner": owner}


# --- Retention ----------------------------------------------------------------------


def _settings(db: Session, *, lock: bool = False) -> AiHistorySettings:
    query = db.query(AiHistorySettings).filter(AiHistorySettings.id == 1)
    row = (query.with_for_update() if lock else query).one_or_none()
    assert row is not None  # 0005_ai_history creates the one row
    return row


def retention(db: Session) -> dict[str, Any]:
    row = _settings(db)
    return {
        "retention_days": row.retention_days,
        "updated_at": iso_or_none(row.updated_at),
    }


def set_retention(db: Session, *, user: User, days: int | None) -> dict[str, Any]:
    """Keep requests ``days`` days, or until their owner deletes them (None)."""
    row = _settings(db, lock=True)
    row.retention_days = days
    row.updated_at = utc_now_naive()
    row.updated_by_user_id = user.id
    db.commit()
    return retention(db)


def remove_expired(db: Session, now: datetime) -> tuple[int, bool]:
    """Delete requests older than the retention period, in bounded batches,
    each committed. Returns how many went and whether more remain."""
    days = _settings(db).retention_days
    db.commit()
    if days is None:
        return 0, False
    return remove_in_batches(
        db,
        AiRequest,
        AiRequest.created_at <= now - timedelta(days=days),
        batch=SWEEP_BATCH,
        batches=SWEEP_BATCHES,
    )
