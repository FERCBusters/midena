"""Two people editing one diagram: a save names the version it started from
and is refused when another version has landed since; the editor's lock is
taken and renewed within a per-account allowance, holds others off, and
never opens a diagram its holder may not read."""

from __future__ import annotations

import ast
import textwrap
from datetime import datetime
from pathlib import Path

from app.api.routes import diagrams
from app.core.config import settings
from app.db.models import DiagramDraft, DiagramVersion
from app.db.session import SessionLocal
from app.main import app
from fastapi.testclient import TestClient
from mosp.core.datetime_utils import utc_now_naive

from tests.conftest import auth_client, peer_wrapper
from tests.support import FLOWCHART, SVG, csrf, make_flowchart, ok, share

APP = Path(__file__).resolve().parents[1] / "app"
EDITED = 'flowchart LR\n    A["Start"] --> B["Check"] --> C["End"]\n'


def _save(client, diagram_uuid, source=EDITED, **extra):
    return client.post(
        f"/v1/diagrams/{diagram_uuid}/save",
        json={
            "diagram_type": "flowchart",
            "flowchart_text": source,
            "svg_xml": SVG,
            **extra,
        },
        headers=csrf(client),
    )


def _lock(client, diagram_uuid, **body):
    return client.post(
        f"/v1/diagrams/{diagram_uuid}/lock", json=body, headers=csrf(client)
    )


def _unlock(client, diagram_uuid):
    return client.delete(f"/v1/diagrams/{diagram_uuid}/lock", headers=csrf(client))


def _versions(diagram_uuid) -> list[tuple[int, str]]:
    with SessionLocal() as s:
        return [
            (row.version_number, row.source_text)
            for row in s.query(DiagramVersion)
            .filter(DiagramVersion.diagram.has(uuid=diagram_uuid))
            .order_by(DiagramVersion.version_number)
        ]


def _two_editors():
    owner, _ = auth_client(role="contributor")
    editor, editor_row = auth_client(role="contributor")
    diagram = make_flowchart(owner, visibility="internal")
    share(owner, diagram["uuid"], editor_row.username, "editor")
    return owner, editor, editor_row, diagram


# -- saves name the version they started from ---------------------------------


def test_a_save_from_a_superseded_version_is_refused_and_keeps_the_draft(client):
    owner, editor, editor_row, diagram = _two_editors()
    uid = diagram["uuid"]
    # Both open version 1; the editor's work is autosaved as their draft.
    ok(
        editor.put(
            f"/v1/diagrams/{uid}/draft",
            json={
                "diagram_type": "flowchart",
                "source_text": "flowchart LR\n  Mine-->Work",
                "base_version_number": 1,
            },
            headers=csrf(editor),
        )
    )
    ok(_save(owner, uid, base_version_number=1))

    refused = _save(editor, uid, "flowchart LR\n  Mine-->Work\n", base_version_number=1)
    assert refused.status_code == 409
    detail = refused.json()["detail"]
    assert detail["base_version_number"] == 1
    assert detail["current_version_number"] == 2
    owner_name = ok(owner.get("/v1/me"))["username"]
    assert detail["updated_by"] == owner_name
    assert datetime.fromisoformat(detail["updated_at"]) <= utc_now_naive()
    # Nothing was saved, and the editor's draft survives.
    assert _versions(uid) == [(1, FLOWCHART.strip()), (2, EDITED.strip())]
    with SessionLocal() as s:
        drafts = s.query(DiagramDraft).filter_by(user_id=editor_row.id).all()
        assert [d.source_text for d in drafts] == ["flowchart LR\n  Mine-->Work"]

    # Saving theirs anyway names the version it now replaces.
    ok(_save(editor, uid, "flowchart LR\n  Mine-->Work\n", base_version_number=2))
    assert [n for n, _ in _versions(uid)] == [1, 2, 3]
    with SessionLocal() as s:
        assert s.query(DiagramDraft).filter_by(user_id=editor_row.id).count() == 0


def test_a_save_naming_the_current_version_or_none_is_kept(client):
    owner, _ = auth_client(role="contributor")
    diagram = make_flowchart(owner)
    assert (
        ok(_save(owner, diagram["uuid"], base_version_number=1))["version_number"] == 2
    )
    # Clients that send no base version save as before.
    assert ok(_save(owner, diagram["uuid"], FLOWCHART))["version_number"] == 3
    # A base newer than the current version is as stale as an older one.
    assert _save(owner, diagram["uuid"], base_version_number=7).status_code == 409


def test_each_version_names_its_author_to_those_who_may_read_it(client):
    owner, owner_row = auth_client(role="contributor")
    editor, editor_row = auth_client(role="contributor")
    reader, reader_row = auth_client(role="viewer")
    outsider, _ = auth_client(role="writer")
    diagram = make_flowchart(owner, visibility="private")
    uid = diagram["uuid"]
    share(owner, uid, editor_row.username, "editor")
    share(owner, uid, reader_row.username, "viewer")
    ok(_save(editor, uid, base_version_number=1))

    listed = ok(reader.get(f"/v1/diagrams/{uid}/versions"))["items"]
    assert [(v["version_number"], v["created_by_username"]) for v in listed] == [
        (2, editor_row.username),
        (1, owner_row.username),
    ]
    one = ok(reader.get(f"/v1/diagram-versions/{listed[0]['id']}"))
    assert one["created_by_username"] == editor_row.username
    assert one["source_text"] == EDITED.strip()
    # Someone who may not read the diagram learns neither the version nor
    # its author.
    refused = outsider.get(f"/v1/diagram-versions/{listed[0]['id']}")
    assert refused.status_code == 404
    assert editor_row.username not in refused.text


def test_the_base_version_is_a_bounded_integer(client):
    owner, _ = auth_client(role="contributor")
    diagram = make_flowchart(owner)
    for base in (0, -1, 2**31, "1", 1.5, True):
        response = _save(owner, diagram["uuid"], base_version_number=base)
        assert response.status_code == 422, base
    assert [n for n, _ in _versions(diagram["uuid"])] == [1]


def test_a_lock_refuses_a_save_whatever_version_it_names(client):
    owner, editor, _, diagram = _two_editors()
    uid = diagram["uuid"]
    ok(_lock(owner, uid))
    assert _save(editor, uid, base_version_number=1).status_code == 423
    assert _save(editor, uid, base_version_number=5).status_code == 423
    assert _save(editor, uid).status_code == 423
    assert [n for n, _ in _versions(uid)] == [1]


# -- the editor's lock --------------------------------------------------------


def test_the_diagram_says_whose_lock_it_is(client):
    owner, editor, editor_row, diagram = _two_editors()
    uid = diagram["uuid"]
    assert ok(owner.get(f"/v1/diagrams/{uid}"))["lock_held_by_me"] is False
    ok(_lock(owner, uid, ttl_seconds=600))
    mine = ok(owner.get(f"/v1/diagrams/{uid}"))
    theirs = ok(editor.get(f"/v1/diagrams/{uid}"))
    assert (mine["locked"], mine["lock_held_by_me"]) == (True, True)
    assert (theirs["locked"], theirs["lock_held_by_me"]) == (True, False)
    assert theirs["locked_by"] == mine["locked_by"] != editor_row.username
    # Renewing moves the expiry on and keeps the holder.
    renewed = ok(_lock(owner, uid, ttl_seconds=900))
    assert renewed["expires_at"] > str(mine["lock_expires_at"])
    assert _lock(editor, uid).status_code == 423


def test_lock_writes_draw_on_a_per_account_allowance(client, monkeypatch):
    monkeypatch.setattr(diagrams, "LOCK_WRITES_PER_MINUTE", 3)
    owner, _ = auth_client(role="contributor")
    other, _ = auth_client(role="contributor")
    diagram = make_flowchart(owner)
    theirs = make_flowchart(other)
    ok(_lock(owner, diagram["uuid"]))
    ok(_lock(owner, diagram["uuid"]))
    # Releasing draws on the same allowance.
    ok(_unlock(owner, diagram["uuid"]))
    refused = _lock(owner, diagram["uuid"])
    assert refused.status_code == 429
    assert int(refused.headers["Retry-After"]) >= 1
    assert _unlock(owner, diagram["uuid"]).status_code == 429
    # Another account has its own allowance.
    ok(_lock(other, theirs["uuid"]))


def test_a_lock_opens_nothing_its_holder_may_not_read(client):
    owner, _, _, diagram = _two_editors()
    uid = diagram["uuid"]
    # An account that reads private diagrams only through their shares.
    editor, editor_row = auth_client(role="writer")
    private = make_flowchart(owner, "Private", visibility="private")
    shared = share(owner, private["uuid"], editor_row.username, "editor")
    ok(_lock(editor, private["uuid"]))
    # Their access ends while they hold the lock.
    ok(owner.delete(f"/v1/diagram-shares/{shared['id']}", headers=csrf(owner)))
    assert editor.get(f"/v1/diagrams/{private['uuid']}").status_code == 404
    assert _lock(editor, private["uuid"]).status_code == 404
    assert _save(editor, private["uuid"], base_version_number=1).status_code == 404
    assert _unlock(editor, private["uuid"]).status_code == 404
    # The owner, held off only by the lock, sees whose it is.
    assert _save(owner, private["uuid"], base_version_number=1).status_code == 423
    # A reader without write access cannot take one.
    viewer, viewer_row = auth_client(role="contributor")
    share(owner, uid, viewer_row.username, "viewer")
    assert _lock(viewer, uid).status_code == 403


def test_api_tokens_take_no_lock(client, monkeypatch):
    monkeypatch.setattr(settings, "api_tokens_enabled", True)
    admin, _ = auth_client(role="admin")
    owner, owner_row = auth_client(role="contributor")
    diagram = make_flowchart(owner, api_access=True)
    token = ok(
        admin.post(
            "/v1/admin/api-tokens",
            json={"name": "KEEN", "user_id": str(owner_row.id)},
            headers=csrf(admin),
        ),
        201,
    )["token"]
    machine = TestClient(peer_wrapper(app), base_url="https://testserver")
    bearer = {"Authorization": f"Bearer {token}"}
    for method in ("POST", "DELETE"):
        response = machine.request(
            method, f"/v1/diagrams/{diagram['uuid']}/lock", json={}, headers=bearer
        )
        assert response.status_code in (401, 403), method
    saved = machine.post(
        f"/v1/diagrams/{diagram['uuid']}/save",
        json={"diagram_type": "flowchart", "flowchart_text": EDITED, "svg_xml": SVG},
        headers=bearer,
    )
    assert saved.status_code in (401, 403)
    assert ok(owner.get(f"/v1/diagrams/{diagram['uuid']}"))["locked"] is False


# -- every new version of an existing diagram checks its base -----------------


def _unchecked_version_writers(source: str) -> list[str]:
    """Functions that add a version to an existing diagram (they make a
    DiagramVersion without making the Diagram) and skip the base check."""
    found = []
    for node in ast.walk(ast.parse(source)):
        if not isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
            continue
        called = {
            inner.func.id
            for inner in ast.walk(node)
            if isinstance(inner, ast.Call) and isinstance(inner.func, ast.Name)
        }
        if (
            "DiagramVersion" in called
            and "Diagram" not in called
            and "_ensure_save_is_current" not in called
        ):
            found.append(node.name)
    return found


def test_every_new_version_of_a_diagram_names_its_base():
    assert {
        str(path.relative_to(APP)): names
        for path in sorted(APP.rglob("*.py"))
        if (names := _unchecked_version_writers(path.read_text()))
    } == {}
    # The check finds a route that adds a version without the base check,
    # and leaves one that creates its diagram alone.
    hostile = textwrap.dedent(
        """
        def restore(db, diagram):
            db.add(DiagramVersion(diagram_id=diagram.id, version_number=9))

        def create(db):
            diagram = Diagram(name="New")
            db.add(DiagramVersion(diagram=diagram, version_number=1))

        def save(db, diagram, payload):
            _ensure_save_is_current(db, diagram, payload.base_version_number)
            db.add(DiagramVersion(diagram_id=diagram.id, version_number=2))
        """
    )
    assert _unchecked_version_writers(hostile) == ["restore"]
