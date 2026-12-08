"""Personal drafts: each person's autosaved work on a diagram, private to
them, written only with write access to the diagram and through the save's
validators, removed by a save, and swept once abandoned."""

from __future__ import annotations

import ast
import textwrap
from datetime import timedelta
from pathlib import Path

import pytest
from app.api.routes import drafts
from app.api.routes.diagrams import MAX_TEXT_SOURCE_CHARS
from app.core.config import settings
from app.db.models import Diagram, DiagramDraft, DiagramLock
from app.db.session import SessionLocal
from app.main import app
from app.services import diagram_drafts
from app.tasks.maintenance import sweep_expired_rows
from fastapi.testclient import TestClient
from mosp.core.datetime_utils import utc_now_naive

from tests.conftest import auth_client, peer_wrapper
from tests.support import (
    BPMN,
    FLOWCHART,
    SEQUENCE,
    SVG,
    csrf,
    make_diagram,
    make_flowchart,
    ok,
    share,
)

APP = Path(__file__).resolve().parents[1] / "app"


def _put(client, diagram_uuid, source=FLOWCHART, *, kind="flowchart", base=1):
    return client.put(
        f"/v1/diagrams/{diagram_uuid}/draft",
        json={
            "diagram_type": kind,
            "source_text": source,
            "base_version_number": base,
        },
        headers=csrf(client),
    )


def _get(client, diagram_uuid):
    return client.get(f"/v1/diagrams/{diagram_uuid}/draft")


def _discard(client, diagram_uuid):
    return client.delete(f"/v1/diagrams/{diagram_uuid}/draft", headers=csrf(client))


def _rows() -> list[DiagramDraft]:
    with SessionLocal() as s:
        rows = s.query(DiagramDraft).order_by(DiagramDraft.updated_at).all()
        s.expunge_all()
        return rows


def _save(client, diagram_uuid, **body):
    return client.post(
        f"/v1/diagrams/{diagram_uuid}/save", json=body, headers=csrf(client)
    )


# -- private to their author --------------------------------------------------


def test_a_draft_is_kept_and_read_back_by_its_author(client):
    owner, owner_row = auth_client(role="contributor")
    diagram = make_flowchart(owner)
    assert _get(owner, diagram["uuid"]).status_code == 404

    saved = ok(_put(owner, diagram["uuid"], "flowchart LR\n  A-->B-->C"))
    assert saved["base_version_number"] == 1
    assert saved["diagram_type"] == "flowchart"
    assert "source_text" not in saved

    draft = ok(_get(owner, diagram["uuid"]))
    assert draft["source_text"] == "flowchart LR\n  A-->B-->C"
    assert (draft["base_version_number"], draft["current_version_number"]) == (1, 1)
    assert draft["updated_at"] == saved["updated_at"]

    # Every autosave replaces the one draft.
    ok(_put(owner, diagram["uuid"], "flowchart LR\n  A-->D"))
    assert [(row.user_id, row.source_text) for row in _rows()] == [
        (owner_row.id, "flowchart LR\n  A-->D")
    ]


def test_no_one_else_reads_or_removes_a_draft_administrators_included(client):
    owner, _ = auth_client(role="contributor")
    editor, editor_row = auth_client(role="contributor")
    admin, _ = auth_client(role="admin")
    diagram = make_flowchart(owner, visibility="internal")
    share(owner, diagram["uuid"], editor_row.username, "editor")
    ok(_put(owner, diagram["uuid"], "flowchart LR\n  Owner-->Work"))

    # Others who may write the diagram have no draft of their own yet.
    assert _get(editor, diagram["uuid"]).status_code == 404
    assert _get(admin, diagram["uuid"]).status_code == 404
    # Their discards remove only their own drafts.
    ok(_discard(admin, diagram["uuid"]))
    ok(_discard(editor, diagram["uuid"]))
    assert len(_rows()) == 1

    # Each keeps a draft of their own beside the owner's.
    ok(_put(editor, diagram["uuid"], "flowchart LR\n  Editor-->Work"))
    ok(_put(admin, diagram["uuid"], "flowchart LR\n  Admin-->Work"))
    assert ok(_get(owner, diagram["uuid"]))["source_text"].endswith("Owner-->Work")
    assert ok(_get(editor, diagram["uuid"]))["source_text"].endswith("Editor-->Work")
    assert ok(_get(admin, diagram["uuid"]))["source_text"].endswith("Admin-->Work")
    assert len(_rows()) == 3

    ok(_discard(owner, diagram["uuid"]))
    assert _get(owner, diagram["uuid"]).status_code == 404
    assert ok(_get(editor, diagram["uuid"]))["source_text"].endswith("Editor-->Work")


def test_a_draft_needs_write_access_to_its_diagram(client):
    owner, _ = auth_client(role="contributor")
    reader, _ = auth_client(role="viewer")
    other_writer, _ = auth_client(role="contributor")
    outsider, _ = auth_client(role="writer")
    team = make_flowchart(owner, "Team", visibility="internal")
    mine = make_flowchart(owner, "Mine", visibility="private")
    # Without diagram.write the route is refused before it runs.
    assert _put(reader, team["uuid"]).status_code == 403
    # A writer who may read but not change the diagram is refused as a save is.
    assert _put(other_writer, team["uuid"]).status_code == 403
    assert _get(other_writer, team["uuid"]).status_code == 404
    # One they cannot read answers as a diagram that does not exist.
    assert _put(outsider, mine["uuid"]).status_code == 404
    assert _get(outsider, mine["uuid"]).status_code == 404
    assert _put(owner, "not-a-uuid").status_code == 404
    assert _discard(owner, "not-a-uuid").status_code == 404
    assert _rows() == []


def test_a_draft_is_unreachable_once_its_author_loses_write_access(client):
    owner, _ = auth_client(role="contributor")
    editor, editor_row = auth_client(role="contributor")
    diagram = make_flowchart(owner, visibility="private")
    share(owner, diagram["uuid"], editor_row.username, "editor")
    ok(_put(editor, diagram["uuid"], "flowchart LR\n  Editor-->Work"))

    share(owner, diagram["uuid"], editor_row.username, "viewer")
    assert _get(editor, diagram["uuid"]).status_code == 404
    assert _put(editor, diagram["uuid"]).status_code == 403
    # Discarding is the author's own: it still removes the draft.
    ok(_discard(editor, diagram["uuid"]))
    assert _rows() == []


def test_signed_out_callers_are_refused(client):
    owner, _ = auth_client(role="contributor")
    diagram = make_flowchart(owner)
    anonymous = TestClient(peer_wrapper(app), base_url="https://testserver")
    anonymous.headers["Origin"] = "https://testserver"
    assert anonymous.get(f"/v1/diagrams/{diagram['uuid']}/draft").status_code == 401
    for method in ("PUT", "DELETE"):
        response = anonymous.request(
            method, f"/v1/diagrams/{diagram['uuid']}/draft", json={}
        )
        assert response.status_code in (401, 403), method


def test_api_tokens_reach_no_draft(client, monkeypatch):
    monkeypatch.setattr(settings, "api_tokens_enabled", True)
    admin, _ = auth_client(role="admin")
    owner, owner_row = auth_client(role="contributor")
    diagram = make_flowchart(owner, api_access=True)
    ok(_put(owner, diagram["uuid"]))
    token = ok(
        admin.post(
            "/v1/admin/api-tokens",
            json={"name": "KEEN", "user_id": str(owner_row.id)},
            headers=csrf(admin),
        ),
        201,
    )["token"]
    machine = TestClient(peer_wrapper(app), base_url="https://testserver")
    response = machine.get(
        f"/v1/diagrams/{diagram['uuid']}/draft",
        headers={"Authorization": f"Bearer {token}"},
    )
    assert response.status_code in (401, 403)


# -- the diagram's lock and its versions --------------------------------------


def test_a_lock_held_by_someone_else_refuses_draft_writes(client):
    owner, _ = auth_client(role="contributor")
    editor, editor_row = auth_client(role="contributor")
    diagram = make_flowchart(owner, visibility="internal")
    share(owner, diagram["uuid"], editor_row.username, "editor")
    ok(owner.post(f"/v1/diagrams/{diagram['uuid']}/lock", json={}, headers=csrf(owner)))
    assert _put(editor, diagram["uuid"]).status_code == 423
    # The lock holder keeps writing.
    ok(_put(owner, diagram["uuid"]))
    # An expired lock refuses nothing.
    with SessionLocal() as s:
        s.query(DiagramLock).update(
            {"expires_at": utc_now_naive() - timedelta(minutes=1)}
        )
        s.commit()
    ok(_put(editor, diagram["uuid"]))


def test_a_draft_names_a_version_of_its_diagram(client):
    owner, _ = auth_client(role="contributor")
    diagram = make_flowchart(owner)
    assert _put(owner, diagram["uuid"], base=2).status_code == 400
    assert _put(owner, diagram["uuid"], base=0).status_code == 422
    assert _put(owner, diagram["uuid"], base=2**31).status_code == 422
    response = owner.put(
        f"/v1/diagrams/{diagram['uuid']}/draft",
        json={
            "diagram_type": "flowchart",
            "source_text": FLOWCHART,
            "base_version_number": "1",
        },
        headers=csrf(owner),
    )
    assert response.status_code == 422
    ok(
        _save(
            owner,
            diagram["uuid"],
            diagram_type="flowchart",
            flowchart_text=FLOWCHART,
            svg_xml=SVG,
        )
    )
    # A draft started from the first version stays so after a newer save.
    ok(_put(owner, diagram["uuid"], base=1))
    draft = ok(_get(owner, diagram["uuid"]))
    assert (draft["base_version_number"], draft["current_version_number"]) == (1, 2)
    ok(_put(owner, diagram["uuid"], base=2))


def test_saving_a_version_removes_the_savers_draft_only(client):
    owner, _ = auth_client(role="contributor")
    editor, editor_row = auth_client(role="contributor")
    diagram = make_flowchart(owner, visibility="internal")
    share(owner, diagram["uuid"], editor_row.username, "editor")
    ok(_put(owner, diagram["uuid"], "flowchart LR\n  Owner-->Work"))
    ok(_put(editor, diagram["uuid"], "flowchart LR\n  Editor-->Work"))

    # A refused save keeps the draft.
    assert (
        _save(
            owner, diagram["uuid"], diagram_type="flowchart", flowchart_text=FLOWCHART
        )
    ).status_code == 400
    assert ok(_get(owner, diagram["uuid"]))

    ok(
        _save(
            owner,
            diagram["uuid"],
            diagram_type="flowchart",
            flowchart_text="flowchart LR\n  Owner-->Work",
            svg_xml=SVG,
        )
    )
    assert _get(owner, diagram["uuid"]).status_code == 404
    assert ok(_get(editor, diagram["uuid"]))["source_text"].endswith("Editor-->Work")


def test_deleting_the_diagram_or_the_account_deletes_its_drafts(client):
    admin, _ = auth_client(role="admin")
    owner, _ = auth_client(role="contributor")
    editor, editor_row = auth_client(role="contributor")
    first = make_flowchart(owner, "First", visibility="internal")
    second = make_flowchart(owner, "Second", visibility="internal")
    for diagram in (first, second):
        share(owner, diagram["uuid"], editor_row.username, "editor")
        ok(_put(editor, diagram["uuid"]))
    ok(_put(owner, second["uuid"]))
    ok(owner.delete(f"/v1/diagrams/{first['uuid']}", headers=csrf(owner)))
    assert len(_rows()) == 2
    ok(admin.delete(f"/v1/admin/users/{editor_row.id}", headers=csrf(admin)))
    assert len(_rows()) == 1


# -- what a draft may hold ----------------------------------------------------


@pytest.mark.parametrize(
    ("kind", "source", "status"),
    [
        ("bpmn", '<!DOCTYPE d [<!ENTITY a "x">]>' + BPMN.split("?>", 1)[1], 400),
        ("bpmn", '<svg xmlns="http://www.w3.org/2000/svg"/>', 400),
        ("bpmn", "not xml", 400),
        ("sequence", "Alice->Bob: <img src=x onerror=alert(1)>", 400),
        ("sequence", "Alice->Bob: hi\x01", 400),
        ("flowchart", "flowchart LR\n  A[<script>alert(1)</script>]", 400),
        ("flowchart", 'flowchart LR\n  click A "javascript:alert(1)"', 400),
        ("flowchart", "   ", 400),
        ("flowchart", "", 422),
        ("mermaid", "flowchart LR\n  A-->B", 422),
    ],
)
def test_a_draft_passes_the_validators_a_save_uses(client, kind, source, status):
    owner, _ = auth_client(role="contributor")
    diagram = make_diagram(owner)
    assert _put(owner, diagram["uuid"], source, kind=kind).status_code == status
    assert _rows() == []


def test_a_draft_of_each_type_is_kept_without_a_drawing(client):
    owner, _ = auth_client(role="contributor")
    diagram = make_diagram(owner)
    for kind, source in (
        ("bpmn", BPMN),
        ("sequence", SEQUENCE),
        ("flowchart", FLOWCHART),
    ):
        ok(_put(owner, diagram["uuid"], source, kind=kind))
        draft = ok(_get(owner, diagram["uuid"]))
        assert (draft["diagram_type"], draft["source_text"]) == (kind, source.strip())


def test_a_draft_is_bounded_as_a_save_is(client):
    owner, _ = auth_client(role="contributor")
    diagram = make_diagram(owner)
    too_long = "flowchart LR\n" + "A-->B\n" * (MAX_TEXT_SOURCE_CHARS // 6 + 1)
    assert _put(owner, diagram["uuid"], too_long).status_code == 413
    huge_bpmn = BPMN.replace(
        "</bpmn:definitions>",
        # Within the payload's character bound, beyond the 3 MiB document.
        "<!--" + "é" * 1_600_000 + "--></bpmn:definitions>",
    )
    assert _put(owner, diagram["uuid"], huge_bpmn, kind="bpmn").status_code == 400
    # Beyond the payload's own bound the body is refused unread.
    over = "x" * 3_000_001
    assert _put(owner, diagram["uuid"], over).status_code == 422
    body = "flowchart LR\n" + "x" * (9 * 1024 * 1024)
    assert _put(owner, diagram["uuid"], body).status_code == 413
    assert _rows() == []


def test_draft_writes_draw_on_a_per_account_allowance(client, monkeypatch):
    monkeypatch.setattr(drafts, "DRAFT_WRITES_PER_MINUTE", 3)
    owner, _ = auth_client(role="contributor")
    other, _ = auth_client(role="contributor")
    diagram = make_flowchart(owner)
    theirs = make_flowchart(other)
    for _ in range(3):
        ok(_put(owner, diagram["uuid"]))
    refused = _put(owner, diagram["uuid"])
    assert refused.status_code == 429
    assert int(refused.headers["Retry-After"]) >= 1
    # Another account has its own allowance.
    ok(_put(other, theirs["uuid"]))


# -- retention ----------------------------------------------------------------


def _age(days_by_diagram: dict[int, float]) -> None:
    with SessionLocal() as s:
        for diagram_id, days in days_by_diagram.items():
            s.query(DiagramDraft).filter(DiagramDraft.diagram_id == diagram_id).update(
                {"updated_at": utc_now_naive() - timedelta(days=days)}
            )
        s.commit()


def _diagram_ids() -> list[int]:
    with SessionLocal() as s:
        return [row.id for row in s.query(Diagram).order_by(Diagram.id)]


def test_the_sweep_removes_drafts_untouched_for_ninety_days(client):
    owner, _ = auth_client(role="contributor")
    for name in ("Fresh", "Nearly", "Stale"):
        diagram = make_flowchart(owner, name)
        ok(_put(owner, diagram["uuid"]))
    fresh, nearly, stale = _diagram_ids()
    _age({fresh: 0, nearly: 89.9, stale: 90.1})
    assert sweep_expired_rows.run()["diagram_drafts"] == 1
    assert sorted(row.diagram_id for row in _rows()) == [fresh, nearly]


def test_the_sweep_removes_a_backlog_in_bounded_batches(client, monkeypatch):
    monkeypatch.setattr(diagram_drafts, "SWEEP_BATCH", 2)
    monkeypatch.setattr(diagram_drafts, "SWEEP_BATCHES", 2)
    owner, _ = auth_client(role="contributor")
    for index in range(6):
        diagram = make_flowchart(owner, f"Flow {index}")
        ok(_put(owner, diagram["uuid"]))
    ids = _diagram_ids()
    _age({diagram_id: 100 for diagram_id in ids[:5]})
    with SessionLocal() as s:
        assert diagram_drafts.remove_stale(s, utc_now_naive()) == (4, True)
    assert sweep_expired_rows.run()["diagram_drafts"] == 1
    assert [row.diagram_id for row in _rows()] == [ids[5]]


# -- contracts ----------------------------------------------------------------


def _draft_queries_without_their_author(source: str) -> list[str]:
    """Functions that touch DiagramDraft without naming the signed-in
    account's id beside it: a draft is read, written and removed only as its
    author's."""
    found = []
    for node in ast.walk(ast.parse(source)):
        if not isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
            continue
        text = ast.unparse(node)
        if "query(DiagramDraft" not in text and "insert(DiagramDraft" not in text:
            continue
        if not ("DiagramDraft.user_id == user.id" in text or "user_id=user.id" in text):
            found.append(node.name)
    return found


def test_every_route_touching_a_draft_names_its_author():
    offenders = {
        path.name: names
        for path in sorted((APP / "api" / "routes").glob("*.py"))
        if (names := _draft_queries_without_their_author(path.read_text()))
    }
    assert offenders == {}


def test_the_author_check_finds_a_route_reading_anyones_draft():
    hostile = textwrap.dedent(
        """
        def peek(db, diagram, user):
            return db.query(DiagramDraft).filter(
                DiagramDraft.diagram_id == diagram.id
            ).first()
        """
    )
    assert _draft_queries_without_their_author(hostile) == ["peek"]


def _hand_rolled_batch_deletes(source: str) -> list[int]:
    """Loops that delete rows: the batch loop lives in
    app.services.sweeps.remove_in_batches alone."""
    found = []
    for node in ast.walk(ast.parse(source)):
        if isinstance(node, (ast.For, ast.While)) and any(
            isinstance(inner, ast.Attribute) and inner.attr == "delete"
            for inner in ast.walk(node)
        ):
            found.append(node.lineno)
    return found


def test_sweeps_delete_in_batches_through_one_helper():
    offenders = {
        str(path.relative_to(APP)): lines
        for path in sorted(APP.rglob("*.py"))
        if path.name != "sweeps.py"
        and (lines := _hand_rolled_batch_deletes(path.read_text()))
    }
    assert offenders == {}


def test_the_batch_check_finds_a_hand_rolled_loop():
    hand_rolled = textwrap.dedent(
        """
        def remove_expired(db, cutoff):
            for _ in range(SWEEP_BATCHES):
                count = db.query(AiRequest).filter(
                    AiRequest.created_at <= cutoff
                ).delete(synchronize_session=False)
                if count < SWEEP_BATCH:
                    return
        """
    )
    assert _hand_rolled_batch_deletes(hand_rolled) == [3]
