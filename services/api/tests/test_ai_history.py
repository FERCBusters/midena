"""The AI history: every request that reaches the AI provider is recorded once,
whatever its outcome; its owner reads and deletes it; administrators read
everyone's and set how long they are kept; the sweep removes them after that.

The provider is played at the HTTP transport (the ``provider`` fixture), so
the real client, its limits and its error handling run, and every request
goes through the assembled application.
"""

from __future__ import annotations

import ast
import json
import time
import uuid
from datetime import timedelta
from pathlib import Path

import httpx2 as httpx
import pytest
from app.core.config import settings
from app.db.models import (
    AiHistorySettings,
    AiRequest,
    AuditLog,
    Diagram,
    Permission,
    User,
)
from app.db.session import SessionLocal
from app.services import ai_history
from app.tasks.maintenance import sweep_expired_rows
from mosp.core.datetime_utils import utc_now_naive
from mosp.security.permissions import bump_authz_versions
from sqlalchemy import text

from tests.conftest import auth_client
from tests.support import csrf, make_flowchart, ok, share

FLOW = "flowchart LR\nA-->B"


def _answer(content, *, finish_reason="stop", tokens=None):
    body = {
        "choices": [{"message": {"content": content}, "finish_reason": finish_reason}]
    }
    if tokens is not None:
        body["usage"] = {"total_tokens": tokens}
    return 200, body


def _ask(client, prompt="two boxes", diagram_type="flowchart", **body):
    return client.post(
        "/v1/diagram-ai/generate",
        json={"diagram_type": diagram_type, "prompt": prompt, **body},
        headers=csrf(client),
    )


def _ask_on(client, diagram_uuid, prompt="two boxes", **body):
    return client.post(
        f"/v1/diagrams/{diagram_uuid}/ai/generate",
        json={"diagram_type": "flowchart", "prompt": prompt, **body},
        headers=csrf(client),
    )


def _rows() -> list[AiRequest]:
    with SessionLocal() as s:
        rows = s.query(AiRequest).order_by(AiRequest.created_at).all()
        s.expunge_all()
        return rows


def _only() -> AiRequest:
    rows = _rows()
    assert len(rows) == 1, rows
    return rows[0]


def _grant(user_id, *codes: str) -> None:
    with SessionLocal() as s:
        account = s.get(User, user_id)
        account.permissions = (
            s.query(Permission).filter(Permission.code.in_(codes)).all()
        )
        bump_authz_versions(s, [account.id])
        s.commit()


def writer_name(client) -> str:
    return ok(client.get("/v1/me"))["username"]


def _clear() -> None:
    with SessionLocal() as s:
        s.query(AiRequest).delete()
        s.commit()


def _stored(row: AiRequest) -> str:
    return repr(
        [
            row.prompt,
            row.earlier_messages,
            row.current_source,
            row.answer,
            row.model,
            row.detail,
        ]
    )


# -- Recording ---------------------------------------------------------------------


def test_a_returned_diagram_is_recorded_with_what_was_sent(client, provider):
    _, state = provider
    state["answer"] = _answer(f"```mermaid\n{FLOW}\n```", tokens=42)
    writer, writer_row = auth_client(role="ai_contributor")
    assert ok(_ask(writer))["code"] == FLOW
    row = _only()
    assert (row.user_id, row.diagram_id, row.diagram_type) == (
        writer_row.id,
        None,
        "flowchart",
    )
    assert (row.prompt, row.earlier_messages, row.current_source) == (
        "two boxes",
        [],
        None,
    )
    assert (row.answer, row.model, row.outcome, row.detail, row.tokens) == (
        FLOW,
        "model-x",
        "ok",
        None,
        42,
    )
    assert 0 <= row.duration_ms < 60_000
    assert row.created_at <= utc_now_naive()


def test_a_request_on_a_diagram_records_the_diagram_turns_and_source(client, provider):
    seen, _ = provider
    writer, _ = auth_client(role="ai_contributor")
    diagram = make_flowchart(writer)
    turns = [
        {"role": "user", "content": "  first  "},
        {"role": "assistant", "content": "flowchart LR\nX-->Y"},
    ]
    ok(_ask_on(writer, diagram["uuid"], prompt="refine it", messages=turns))
    row = _only()
    assert row.diagram_id == diagram["id"]
    assert row.prompt == "refine it"
    # As the provider was sent them: trimmed.
    assert row.earlier_messages == [
        {"role": "user", "content": "first"},
        {"role": "assistant", "content": "flowchart LR\nX-->Y"},
    ]
    # The saved version's source, which the provider was sent.
    assert row.current_source == 'flowchart LR\n    A["Start"] --> B["End"]'
    sent = json.loads(seen[0].content)["messages"][1]["content"]
    assert row.current_source in sent


def test_the_browsers_source_is_recorded_as_far_as_it_was_sent(client, provider):
    seen, _ = provider
    writer, _ = auth_client(role="ai_contributor")
    source = "flowchart LR\n" + "A-->B\n" * 4000
    ok(_ask(writer, current_source=source))
    row = _only()
    assert row.current_source == source.strip()[:12_000]
    assert len(row.current_source) == 12_000


def test_a_turn_without_a_prompt_keeps_its_turns_as_earlier_ones(client, provider):
    writer, _ = auth_client(role="ai_contributor")
    response = writer.post(
        "/v1/diagram-ai/generate",
        json={
            "diagram_type": "flowchart",
            "messages": [
                {"role": "user", "content": "two boxes"},
                {"role": "assistant", "content": "flowchart LR\nA-->B"},
            ],
        },
        headers=csrf(writer),
    )
    ok(response)
    row = _only()
    assert row.prompt == ""
    assert [turn["role"] for turn in row.earlier_messages] == ["user", "assistant"]


def test_an_answer_cut_short_is_recorded_as_refused(client, provider):
    _, state = provider
    writer, _ = auth_client(role="ai_contributor")
    cut = "flowchart TD\nsubgraph S[Part]\nA --> B\nB --> HYB"
    state["answer"] = _answer(cut, finish_reason="length", tokens=16000)
    response = _ask(writer)
    assert response.status_code == 502
    row = _only()
    assert (row.outcome, row.answer, row.tokens) == ("refused", cut, 16000)
    assert row.detail == response.json()["detail"]
    assert "MIDENA_AI_MAX_TOKENS" in row.detail


def test_unsafe_code_is_refused_and_recorded_as_written(client, provider):
    _, state = provider
    writer, _ = auth_client(role="ai_contributor")
    unsafe = 'flowchart LR\nA["<script>x</script>"]'
    state["answer"] = _answer(unsafe, tokens=7)
    response = _ask(writer)
    assert response.status_code == 400
    row = _only()
    assert (row.outcome, row.answer, row.tokens) == ("refused", unsafe, 7)
    assert row.detail == "Flowchart code contains unsafe markup"


@pytest.mark.parametrize(
    "answer,detail",
    [
        ((200, b"not json"), "unexpected response shape"),
        (
            (200, {"choices": [{"message": {"content": None}}]}),
            "unexpected response shape",
        ),
        ((200, {"choices": [{"message": {"content": "  "}}]}), "empty diagram"),
        ((200, b"{" + b" " * (2 * 1024 * 1024)), "unexpectedly large answer"),
    ],
)
def test_answers_midena_cannot_use_are_recorded_as_refused(
    client, provider, answer, detail
):
    _, state = provider
    writer, _ = auth_client(role="ai_contributor")
    state["answer"] = answer
    assert _ask(writer).status_code == 502
    row = _only()
    assert (row.outcome, row.answer) == ("refused", None)
    assert detail in row.detail


def test_a_provider_error_is_recorded_as_failed_without_its_body(client, provider):
    _, state = provider
    writer, _ = auth_client(role="ai_contributor")
    secret = "key sk-live-123 belongs to org 42"
    state["answer"] = (
        500,
        {"error": {"message": secret}, "usage": {"total_tokens": 9}},
    )
    response = _ask(writer)
    assert response.status_code == 502 and "sk-live" not in response.text
    row = _only()
    assert (row.outcome, row.answer, row.tokens) == ("failed", None, None)
    assert row.detail == "The AI provider refused the request (HTTP 500)."
    assert "sk-live" not in _stored(row)
    # Nor do the history's routes show it.
    listed = ok(writer.get(f"/v1/me/ai-history/{row.id}"))
    assert "sk-live" not in repr(listed)
    # A large error body is the provider failing, too.
    _clear()
    state["answer"] = (503, b"x" * (2 * 1024 * 1024))
    assert _ask(writer).status_code == 502
    assert _only().outcome == "failed"


@pytest.mark.parametrize(
    "error,detail",
    [
        (httpx.ConnectTimeout("slow"), "timed out"),
        (httpx.ConnectError("refused"), "could not be reached"),
    ],
)
def test_an_unreachable_provider_is_recorded_as_failed(client, provider, error, detail):
    _, state = provider

    def fail():
        raise error

    state["answer"] = fail
    writer, _ = auth_client(role="ai_contributor")
    assert _ask(writer).status_code == 502
    row = _only()
    assert (row.outcome, row.answer, row.tokens) == ("failed", None, None)
    assert detail in row.detail


def test_an_unexpected_error_is_recorded_as_failed(client, provider, monkeypatch):
    from app.api.routes import diagrams

    async def broken(**_):
        raise RuntimeError("provider library secret")

    monkeypatch.setattr(diagrams, "generate_diagram_code", broken)
    writer, _ = auth_client(role="ai_contributor")
    with pytest.raises(RuntimeError):
        _ask(writer)
    row = _only()
    assert row.outcome == "failed"
    assert row.detail == "MIDENA could not complete the request."


@pytest.mark.parametrize("tokens", [0, -5, True, 1.5, "12", 2**31, None, {"n": 1}])
def test_only_a_positive_whole_token_count_is_kept(client, provider, tokens):
    _, state = provider
    status, body = _answer(FLOW)
    body["usage"] = {"total_tokens": tokens}
    state["answer"] = (status, body)
    writer, _ = auth_client(role="ai_contributor")
    ok(_ask(writer))
    assert _only().tokens is None


def test_nothing_is_recorded_for_requests_refused_before_the_provider(
    client, provider, monkeypatch
):
    seen, _ = provider
    viewer, _ = auth_client(role="viewer")
    contributor, _ = auth_client(role="contributor")
    writer, _ = auth_client(role="ai_contributor")
    assert _ask(viewer).status_code == 403
    assert _ask(contributor).status_code == 403
    assert _ask(writer, prompt="   ").status_code == 400
    assert _ask(writer, diagram_type="bpmn").status_code == 422
    # Another account's lock.
    owner, _ = auth_client(role="ai_contributor")
    diagram = make_flowchart(owner)
    share(owner, diagram["uuid"], writer_name(writer), role="editor")
    ok(owner.post(f"/v1/diagrams/{diagram['uuid']}/lock", json={}, headers=csrf(owner)))
    assert _ask_on(writer, diagram["uuid"]).status_code == 423
    # The allowance spent.
    # (The blank prompt above was counted: it was refused after admission.)
    monkeypatch.setattr(settings, "ai_rate_limit_attempts", 2)
    ok(_ask(writer))
    assert _ask(writer).status_code == 429
    # Not configured.
    monkeypatch.setattr(settings, "ai_api_key", "")
    assert _ask(writer).status_code == 503
    assert len(seen) == 1
    assert [row.outcome for row in _rows()] == ["ok"]


def test_nothing_is_recorded_while_ai_generation_is_off(client, provider):
    admin, _ = auth_client(role="admin")
    switched = admin.put(
        "/v1/admin/features",
        json={"version": 0, "changes": {"ai_generation": False}},
        headers=csrf(admin),
    )
    ok(switched)
    assert _ask(admin).status_code == 404
    assert _rows() == []


def test_no_transaction_is_open_while_the_provider_works(client, provider):
    """The request's session commits before the provider is asked, so no
    row lock or snapshot is held while a model thinks for minutes."""
    _, state = provider
    open_transactions = []

    def answer():
        with SessionLocal() as s:
            open_transactions.append(
                s.execute(
                    text(
                        "SELECT count(*) FROM pg_stat_activity WHERE datname ="
                        " current_database() AND pid <> pg_backend_pid() AND state"
                        " LIKE 'idle in transaction%'"
                    )
                ).scalar()
            )
        return httpx.Response(200, json=_answer(FLOW)[1])

    state["answer"] = answer
    writer, _ = auth_client(role="ai_contributor")
    diagram = make_flowchart(writer)
    ok(_ask_on(writer, diagram["uuid"]))
    assert open_transactions == [0]


def test_a_diagram_deleted_while_the_provider_works_is_not_named(client, provider):
    _, state = provider
    writer, _ = auth_client(role="ai_contributor")
    diagram = make_flowchart(writer)

    def answer():
        with SessionLocal() as s:
            s.query(Diagram).filter(Diagram.id == diagram["id"]).delete()
            s.commit()
        return httpx.Response(200, json=_answer(FLOW)[1])

    state["answer"] = answer
    ok(_ask_on(writer, diagram["uuid"]))
    row = _only()
    assert (row.outcome, row.diagram_id) == ("ok", None)


def test_deleting_the_diagram_later_keeps_the_record(client, provider):
    writer, _ = auth_client(role="ai_contributor")
    diagram = make_flowchart(writer)
    ok(_ask_on(writer, diagram["uuid"]))
    ok(writer.delete(f"/v1/diagrams/{diagram['uuid']}", headers=csrf(writer)))
    row = _only()
    assert row.diagram_id is None
    assert ok(writer.get(f"/v1/me/ai-history/{row.id}"))["diagram"] is None


# -- Every provider call is recorded ---------------------------------------------------


def _unrecorded_provider_calls(source: str) -> list[str]:
    """Top-level functions that ask the provider (generate_diagram_code)
    without recording the request (ai_history.record) anywhere in them."""
    found = []
    for function in ast.parse(source).body:
        if not isinstance(function, (ast.FunctionDef, ast.AsyncFunctionDef)):
            continue
        names = {
            node.id if isinstance(node, ast.Name) else node.attr
            for node in ast.walk(function)
            if isinstance(node, (ast.Name, ast.Attribute))
        }
        if "generate_diagram_code" in names and "record" not in names:
            found.append(function.name)
    return found


def test_every_provider_call_is_recorded():
    app = Path(__file__).resolve().parents[1] / "app"
    callers = {}
    for path in sorted(app.rglob("*.py")):
        source = path.read_text()
        if "generate_diagram_code" in source:
            callers[str(path.relative_to(app))] = _unrecorded_provider_calls(source)
    assert callers == {
        "api/routes/diagrams.py": [],
        "services/diagram_ai.py": [],
    }


def test_the_record_check_finds_a_call_that_records_nothing():
    assert _unrecorded_provider_calls(
        "def route():\n    return generate_diagram_code(diagram_type='flowchart')\n"
    ) == ["route"]
    assert (
        _unrecorded_provider_calls(
            "async def route():\n"
            "    answer = await generate_diagram_code()\n"
            "    ai_history.record(db, outcome='ok')\n"
        )
        == []
    )


# -- Stored text ---------------------------------------------------------------------


def test_stored_text_is_plain_and_clipped():
    assert ai_history.plain("a\x00b", 10) == "a\ufffdb"
    # A lone surrogate, as a JSON escape decodes to one.
    assert ai_history.plain("x\ud800y", 10) == "x\ufffdy"
    # A pair becomes the character it encodes.
    assert ai_history.plain("\ud83d\ude00", 10) == "\U0001f600"
    # Controls go, tab and line feed stay, and CRLF becomes a line feed.
    assert ai_history.plain("a\r\nb\rc\td\x1b[31m\x7f\x85", 50) == "a\nbc\td[31m"
    # Bidirectional overrides, zero-width spaces and tag characters draw as
    # nothing; a reviewer would not see what they hide or reorder.
    hidden = "safe\u202egnp.exe\u2066\u200b\ufeff\U000e0041\U000e0069"
    assert ai_history.plain(hidden, 50) == "safegnp.exe"
    # A pair split by a hidden character cannot join into a tag afterwards.
    assert ai_history.plain("\udb40\u202e\udc41", 10) == "\ufffd\ufffd"
    # Emoji sequences keep their joiners.
    family = "\U0001f468\u200d\U0001f469\u200d\U0001f467"
    assert ai_history.plain(family, 10) == family
    clipped = ai_history.plain("x" * 100, 50)
    assert clipped == "x" * 38 + " [truncated]" and len(clipped) == 50
    assert ai_history.plain("x" * 50, 50) == "x" * 50


def test_cleaning_the_largest_text_is_linear():
    """The costliest accepted input: a megabyte (the provider's answer limit)
    of characters every step removes or replaces."""
    worst = ("\x00\ud800\u202e\U000e0041\r\n" * 200_000)[: 1024 * 1024]
    started = time.perf_counter()
    ai_history.plain(worst, ai_history.MAX_ANSWER_CHARS)
    small = time.perf_counter() - started
    started = time.perf_counter()
    ai_history.plain(worst * 4, ai_history.MAX_ANSWER_CHARS)
    large = time.perf_counter() - started
    assert small < 1.0
    assert large < max(small * 10, 0.5)


def test_the_largest_accepted_request_is_stored_clipped(client, provider):
    _, state = provider
    writer, _ = auth_client(role="ai_contributor")
    long_answer = FLOW + "\n" + "B-->C\n" * 6000
    state["answer"] = _answer(long_answer)
    turns = [
        {
            "role": "user" if i % 2 == 0 else "assistant",
            "content": f"{i:02d}" + "m" * 19_998,
        }
        for i in range(16)
    ]
    hostile = "<img src=x onerror=alert(1)>\x00\u202e"
    response = _ask(
        writer,
        prompt=hostile + "p" * (20_000 - len(hostile)),
        messages=turns,
        current_source="s" * 200_000,
    )
    assert ok(response)["code"] == long_answer.strip()
    row = _only()
    assert len(row.prompt) == ai_history.MAX_PROMPT_CHARS
    assert row.prompt.startswith("<img src=x onerror=alert(1)>\ufffdpp")
    assert row.prompt.endswith(" [truncated]")
    # The provider is sent the latest 16 turns, the prompt among them.
    assert len(row.earlier_messages) == 15
    assert row.earlier_messages[0]["content"].startswith("01m")
    for turn in row.earlier_messages:
        assert len(turn["content"]) == ai_history.MAX_MESSAGE_CHARS
        assert turn["content"].endswith(" [truncated]")
    assert row.current_source == "s" * 12_000
    assert len(row.answer) == ai_history.MAX_ANSWER_CHARS
    assert row.answer.endswith(" [truncated]")


def test_recording_refuses_an_unknown_outcome(db):
    with pytest.raises(ValueError):
        ai_history.record(
            db,
            user_id=uuid.uuid4(),
            diagram_id=None,
            diagram_type="flowchart",
            turns=[],
            current_source=None,
            model="m",
            outcome="maybe",
            duration_ms=1,
        )


def test_at_most_forty_earlier_turns_are_kept(db):
    _, owner = auth_client(role="ai_contributor")
    turns = [{"role": "assistant", "content": str(i)} for i in range(45)]
    turns.append({"role": "user", "content": "now"})
    ai_history.record(
        db,
        user_id=owner.id,
        diagram_id=None,
        diagram_type="flowchart",
        turns=turns,
        current_source="",
        model="m",
        outcome="ok",
        duration_ms=-3,
    )
    row = _only()
    assert row.prompt == "now"
    assert [turn["content"] for turn in row.earlier_messages] == [
        str(i) for i in range(5, 45)
    ]
    assert (row.current_source, row.duration_ms) == ("", 0)


# -- The owner's history -------------------------------------------------------------


def _history(client, **params):
    return ok(client.get("/v1/me/ai-history", params=params))


def test_an_account_reads_its_own_requests_newest_first(client, provider):
    _, state = provider
    writer, _ = auth_client(role="ai_contributor")
    other, _ = auth_client(role="ai_contributor")
    diagram = make_flowchart(writer, name="Order <flow>")
    ok(_ask(writer, prompt="first " + "x" * 300))
    ok(_ask_on(writer, diagram["uuid"], prompt="second"))
    state["answer"] = (500, {})
    _ask(other, prompt="someone else's")

    listed = _history(writer)
    assert (listed["total"], listed["offset"], listed["limit"]) == (2, 0, 50)
    second, first = listed["items"]
    assert set(second) == {
        "id",
        "created_at",
        "diagram",
        "diagram_type",
        "prompt",
        "outcome",
        "model",
    }
    assert second["diagram"] == {"uuid": diagram["uuid"], "name": "Order <flow>"}
    assert (second["prompt"], second["outcome"], second["model"]) == (
        "second",
        "ok",
        "model-x",
    )
    assert first["diagram"] is None
    # A listing shows the start of a long prompt.
    assert len(first["prompt"]) == 200 and first["prompt"].endswith("…")

    full = ok(writer.get(f"/v1/me/ai-history/{first['id']}"))
    assert full["prompt"] == "first " + "x" * 300
    assert (full["answer"], full["tokens"], full["detail"]) == (FLOW, None, None)
    assert full["earlier_messages"] == [] and full["current_source"] is None
    assert isinstance(full["duration_ms"], int)

    theirs = _history(other)["items"]
    assert [item["outcome"] for item in theirs] == ["failed"]
    assert (
        ok(writer.get("/v1/me/ai-history", params={"offset": 1}))["items"][0]["id"]
        == first["id"]
    )
    for params in ({"offset": -1}, {"offset": 1_000_001}):
        assert writer.get("/v1/me/ai-history", params=params).status_code == 422


def test_a_history_pages_in_fifties(client, db):
    _, owner = auth_client(role="ai_contributor")
    for i in range(51):
        db.add(
            AiRequest(
                user_id=owner.id,
                diagram_type="flowchart",
                prompt=str(i),
                earlier_messages=[],
                model="m",
                outcome="ok",
                duration_ms=1,
                created_at=utc_now_naive() - timedelta(minutes=i),
            )
        )
    db.commit()
    with SessionLocal() as s:
        username = s.get(User, owner.id).username
    admin, _ = auth_client(role="admin")
    page = ok(admin.get("/v1/admin/ai-history", params={"username": username}))
    assert (page["total"], len(page["items"])) == (51, 50)
    assert page["items"][0]["prompt"] == "0"
    rest = ok(
        admin.get("/v1/admin/ai-history", params={"username": username, "offset": 50})
    )
    assert [item["prompt"] for item in rest["items"]] == ["50"]


def test_a_diagram_the_account_can_no_longer_read_is_not_named(client, provider):
    owner, _ = auth_client(role="contributor")
    writer, writer_row = auth_client(role="viewer")
    _grant(writer_row.id, "diagram.write", "diagram.ai")
    diagram = make_flowchart(owner, name="Secret plan", visibility="private")
    granted = share(owner, diagram["uuid"], writer_name(writer), role="editor")
    turns = [
        {"role": "user", "content": "my words"},
        {"role": "assistant", "content": "flowchart LR\nSecretStep-->B"},
    ]
    ok(_ask_on(writer, diagram["uuid"], prompt="mine", messages=turns))
    item = _history(writer)["items"][0]
    assert item["diagram"] == {"uuid": diagram["uuid"], "name": "Secret plan"}
    full = ok(writer.get(f"/v1/me/ai-history/{item['id']}"))
    assert "Start" in full["current_source"] and full["answer"] == FLOW

    ok(owner.delete(f"/v1/diagram-shares/{granted['id']}", headers=csrf(owner)))
    item = _history(writer)["items"][0]
    assert item["diagram"] is None
    full = writer.get(f"/v1/me/ai-history/{item['id']}")
    withheld = ok(full)
    assert withheld["diagram"] is None
    # What came from the diagram follows its visibility; the account's own
    # words stay its own.
    assert withheld["current_source"] == ai_history.WITHHELD
    assert withheld["answer"] == ai_history.WITHHELD
    assert withheld["earlier_messages"] == [
        {"role": "user", "content": "my words"},
        {"role": "assistant", "content": ai_history.WITHHELD},
    ]
    assert withheld["prompt"] == "mine"
    for secret in ("Secret plan", "Start", "SecretStep", "A-->B"):
        assert secret not in full.text, secret
    # Administrators read every diagram, so they see which one it was.
    admin, _ = auth_client(role="admin")
    reviewed = ok(admin.get(f"/v1/admin/ai-history/{item['id']}"))
    assert reviewed["diagram"]["name"] == "Secret plan"
    assert reviewed["answer"] == FLOW and "Start" in reviewed["current_source"]
    # A diagram deleted since names nothing and withholds nothing: there is
    # no visibility left to follow.
    ok(owner.delete(f"/v1/diagrams/{diagram['uuid']}", headers=csrf(owner)))
    assert ok(writer.get(f"/v1/me/ai-history/{item['id']}"))["answer"] == FLOW


def test_an_account_deletes_its_own_requests_only(client, provider):
    writer, _ = auth_client(role="ai_contributor")
    other, _ = auth_client(role="ai_contributor")
    ok(_ask(writer, prompt="mine"))
    ok(_ask(other, prompt="theirs"))
    mine = _history(writer)["items"][0]["id"]
    theirs = _history(other)["items"][0]["id"]

    for path in (f"/v1/me/ai-history/{theirs}", "/v1/me/ai-history/not-an-id"):
        assert writer.get(path).status_code == 404
        assert writer.delete(path, headers=csrf(writer)).status_code == 404
    assert writer.get(f"/v1/me/ai-history/{uuid.uuid4()}").status_code == 404
    # A write without the CSRF proof is refused before the route runs.
    assert writer.delete(f"/v1/me/ai-history/{mine}").status_code == 403

    assert ok(writer.delete(f"/v1/me/ai-history/{mine}", headers=csrf(writer))) == {
        "ok": True
    }
    assert _history(writer)["items"] == []
    assert (
        writer.delete(f"/v1/me/ai-history/{mine}", headers=csrf(writer)).status_code
        == 404
    )
    assert [row.prompt for row in _rows()] == ["theirs"]


def test_an_administrator_cannot_delete_anyone_elses_request(client, provider):
    writer, _ = auth_client(role="ai_contributor")
    ok(_ask(writer))
    request_id = _history(writer)["items"][0]["id"]
    admin, _ = auth_client(role="admin")
    assert (
        admin.delete(f"/v1/me/ai-history/{request_id}", headers=csrf(admin)).status_code
        == 404
    )
    assert admin.delete(
        f"/v1/admin/ai-history/{request_id}", headers=csrf(admin)
    ).status_code in (403, 405)
    assert len(_rows()) == 1


def test_signed_out_visitors_read_nothing(client):
    for path in (
        "/v1/me/ai-history",
        f"/v1/me/ai-history/{uuid.uuid4()}",
        "/v1/admin/ai-history",
        "/v1/admin/ai-history-retention",
    ):
        assert client.get(path).status_code == 401, path


def test_the_history_stays_readable_while_ai_generation_is_off(client, provider):
    admin, _ = auth_client(role="admin")
    writer, _ = auth_client(role="ai_contributor")
    ok(_ask(writer))
    ok(
        admin.put(
            "/v1/admin/features",
            json={"version": 0, "changes": {"ai_generation": False}},
            headers=csrf(admin),
        )
    )
    request_id = _history(writer)["items"][0]["id"]
    ok(writer.get(f"/v1/me/ai-history/{request_id}"))
    assert ok(admin.get("/v1/admin/ai-history"))["total"] == 1
    ok(writer.delete(f"/v1/me/ai-history/{request_id}", headers=csrf(writer)))


# -- Administrators' review ----------------------------------------------------------


def test_administrators_review_every_request_read_only(client, provider):
    _, state = provider
    alice, alice_row = auth_client(
        f"alice_{uuid.uuid4().hex[:6]}", role="ai_contributor"
    )
    bob, bob_row = auth_client(f"bob%{uuid.uuid4().hex[:6]}", role="ai_contributor")
    ok(_ask(alice, prompt="alice's"))
    state["answer"] = _answer("<img src=x onerror=alert(1)>")
    assert _ask(bob, prompt="bob's", diagram_type="sequence").status_code == 502

    # An ordinary account reads none of it.
    first = _history(alice)["items"][0]["id"]
    for path in (
        "/v1/admin/ai-history",
        f"/v1/admin/ai-history/{first}",
        "/v1/admin/ai-history-retention",
    ):
        assert alice.get(path).status_code == 403, path

    admin, admin_row = auth_client(role="admin")
    every = ok(admin.get("/v1/admin/ai-history"))
    assert [(item["prompt"], item["owner"]) for item in every["items"]] == [
        ("bob's", bob_row.username),
        ("alice's", alice_row.username),
    ]
    assert (every["total"], every["offset"], every["limit"]) == (2, 0, 50)
    assert every["items"][0]["outcome"] == "refused"

    # The name filter is a plain substring: "%" and "_" match only themselves.
    for name, expected in (
        ("alice_", ["alice's"]),
        ("bob%", ["bob's"]),
        ("%", ["bob's"]),
        ("_", ["alice's"]),
        ("ALICE", ["alice's"]),
        ("nobody", []),
    ):
        found = ok(admin.get("/v1/admin/ai-history", params={"username": name}))
        assert [item["prompt"] for item in found["items"]] == expected, name
    for params in ({"offset": -1}, {"offset": 1_000_001}, {"username": "x" * 129}):
        assert admin.get("/v1/admin/ai-history", params=params).status_code == 422

    bobs = every["items"][0]["id"]
    reviewed = ok(admin.get(f"/v1/admin/ai-history/{bobs}"))
    assert reviewed["owner"] == bob_row.username
    assert reviewed["answer"] == "<img src=x onerror=alert(1)>"
    assert reviewed["detail"] == (
        "The AI provider returned text that does not look like sequence diagram code"
    )
    assert reviewed["diagram_type"] == "sequence"
    for missing in (str(uuid.uuid4()), "not-an-id"):
        assert admin.get(f"/v1/admin/ai-history/{missing}").status_code == 404

    # Reading is recorded in the audit trail under the administrator.
    with SessionLocal() as s:
        audited = (
            s.query(AuditLog)
            .filter(AuditLog.path == f"/v1/admin/ai-history/{bobs}")
            .all()
        )
    assert [(row.username, row.method, row.status_code) for row in audited] == [
        (admin_row.username, "GET", 200)
    ]


def test_administrators_set_the_retention(client):
    writer, _ = auth_client(role="ai_contributor")
    assert (
        writer.put(
            "/v1/admin/ai-history-retention",
            json={"retention_days": 1},
            headers=csrf(writer),
        ).status_code
        == 403
    )
    admin, admin_row = auth_client(role="admin")
    assert ok(admin.get("/v1/admin/ai-history-retention"))["retention_days"] == 30
    for bad in (0, 3651, -1, "7", 1.5, True):
        answer = admin.put(
            "/v1/admin/ai-history-retention",
            json={"retention_days": bad},
            headers=csrf(admin),
        )
        assert answer.status_code == 422, bad
    for body in ({}, {"retention_days": 7, "other": 1}):
        assert (
            admin.put(
                "/v1/admin/ai-history-retention", json=body, headers=csrf(admin)
            ).status_code
            == 422
        )
    for days in (1, 3650, None, 7):
        saved = ok(
            admin.put(
                "/v1/admin/ai-history-retention",
                json={"retention_days": days},
                headers=csrf(admin),
            )
        )
        assert saved["retention_days"] == days
        assert saved["updated_at"]
    assert ok(admin.get("/v1/admin/ai-history-retention"))["retention_days"] == 7
    with SessionLocal() as s:
        row = s.get(AiHistorySettings, 1)
        assert (row.retention_days, row.updated_by_user_id) == (7, admin_row.id)


# -- Retention -----------------------------------------------------------------------


def _aged(user_id, *ages_in_days: float) -> None:
    now = utc_now_naive()
    with SessionLocal() as s:
        for age in ages_in_days:
            s.add(
                AiRequest(
                    user_id=user_id,
                    diagram_type="flowchart",
                    prompt=f"{age} days old",
                    earlier_messages=[],
                    model="m",
                    outcome="ok",
                    duration_ms=1,
                    created_at=now - timedelta(days=age),
                )
            )
        s.commit()


def _keep(days: int | None) -> None:
    with SessionLocal() as s:
        s.get(AiHistorySettings, 1).retention_days = days
        s.commit()


def test_the_sweep_removes_requests_past_the_retention(client):
    _, owner = auth_client(role="ai_contributor")
    _aged(owner.id, 0, 29.9, 30.1, 400)
    assert sweep_expired_rows.run()["ai_requests"] == 2
    assert sorted(row.prompt for row in _rows()) == ["0 days old", "29.9 days old"]

    _keep(1)
    assert sweep_expired_rows.run()["ai_requests"] == 1
    assert [row.prompt for row in _rows()] == ["0 days old"]


def test_the_sweep_keeps_everything_without_a_retention(client):
    _, owner = auth_client(role="ai_contributor")
    _keep(None)
    _aged(owner.id, 0, 4000)
    assert sweep_expired_rows.run()["ai_requests"] == 0
    assert len(_rows()) == 2


def test_the_sweep_removes_a_backlog_in_bounded_batches(client, monkeypatch, db):
    _, owner = auth_client(role="ai_contributor")
    monkeypatch.setattr(ai_history, "SWEEP_BATCH", 2)
    monkeypatch.setattr(ai_history, "SWEEP_BATCHES", 2)
    _aged(owner.id, *range(31, 41), 1)
    assert ai_history.remove_expired(db, utc_now_naive()) == (4, True)
    assert len(_rows()) == 7
    # The sweep goes on from where the last run stopped, a run at a time.
    assert sweep_expired_rows.run()["ai_requests"] == 4
    assert sweep_expired_rows.run()["ai_requests"] == 2
    assert [row.prompt for row in _rows()] == ["1 days old"]


def test_deleting_an_account_deletes_its_requests(client, provider):
    writer, writer_row = auth_client(role="ai_contributor")
    ok(_ask(writer))
    admin, _ = auth_client(role="admin")
    ok(admin.delete(f"/v1/admin/users/{writer_row.id}", headers=csrf(admin)))
    assert _rows() == []
