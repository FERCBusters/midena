"""Element links: made, moved to another element and deleted under one rule.

A link is attached to an element id and saved at once, while the drawing is
versioned and kept as personal drafts, so a link can name an element the
drawing no longer has. Moving it (PATCH /v1/entity-links/{id}) attaches it
again. Each of the three writes needs write access to the link's own diagram,
takes the diagram's row and is refused while someone else holds its edit
lock."""

from __future__ import annotations

import pytest
from app.api.routes import diagrams
from app.core.config import settings
from app.db.models import AuditLog, EntityChangelog
from app.db.session import SessionLocal
from app.main import app
from fastapi.testclient import TestClient

from tests.conftest import auth_client, peer_wrapper
from tests.support import csrf, make_diagram, ok, share
from tests.test_route_policy import WRITES


def _link(client, diagram_uuid: str, element_id: str = "Gone_1", **fields) -> dict:
    body = {
        "element_id": element_id,
        "label": "Runbook",
        "url": "https://wiki.example/runbook",
        **fields,
    }
    return ok(
        client.post(
            f"/v1/diagrams/{diagram_uuid}/entity-links",
            json=body,
            headers=csrf(client),
        )
    )


def _move(client, link_id, element_id="StartEvent_1"):
    return client.patch(
        f"/v1/entity-links/{link_id}",
        json={"element_id": element_id},
        headers=csrf(client),
    )


def _elements(client, diagram_uuid: str) -> dict[int, str]:
    items = ok(client.get(f"/v1/diagrams/{diagram_uuid}/entity-links"))["items"]
    return {item["id"]: item["element_id"] for item in items}


def test_a_link_moves_to_another_element_and_its_history_says_so(client):
    owner, owner_row = auth_client(role="contributor")
    diagram = make_diagram(owner)
    link = _link(owner, diagram["uuid"])

    moved = ok(_move(owner, link["id"]))
    assert (moved["id"], moved["element_id"]) == (link["id"], "StartEvent_1")
    assert (moved["label"], moved["url"]) == (link["label"], link["url"])
    assert _elements(owner, diagram["uuid"]) == {link["id"]: "StartEvent_1"}

    with SessionLocal() as s:
        history = (
            s.query(EntityChangelog)
            .filter(
                EntityChangelog.entity_type == "diagram_entity_link",
                EntityChangelog.entity_id == link["id"],
            )
            .order_by(EntityChangelog.changed_at)
            .all()
        )
        audited = (
            s.query(AuditLog)
            .filter(AuditLog.path == f"/v1/entity-links/{link['id']}")
            .all()
        )
    assert [row.action for row in history] == ["created", "updated"]
    update = history[-1]
    assert update.changed_by_username == owner_row.username
    assert (update.request_method, update.request_path) == (
        "PATCH",
        f"/v1/entity-links/{link['id']}",
    )
    assert [(c["field"], c["before"], c["after"]) for c in update.changes] == [
        ("element_id", "Gone_1", "StartEvent_1")
    ]
    assert [(row.username, row.method, row.status_code) for row in audited] == [
        (owner_row.username, "PATCH", 200)
    ]


def test_moving_onto_an_element_that_has_the_same_link_is_a_conflict(client):
    owner, _ = auth_client(role="contributor")
    diagram = make_diagram(owner)
    _link(owner, diagram["uuid"], "StartEvent_1", entity_ref="runbook")
    detached = _link(owner, diagram["uuid"], "Gone_1", entity_ref="runbook")
    refused = _move(owner, detached["id"])
    assert refused.status_code == 409
    assert _elements(owner, diagram["uuid"])[detached["id"]] == "Gone_1"


def test_only_those_who_may_change_the_links_diagram_move_or_delete_it(client):
    owner, _ = auth_client(role="contributor")
    reader, reader_row = auth_client(role="viewer")
    # Writes diagrams without reading others' private ones.
    stranger, _ = auth_client(role="writer")
    internal = make_diagram(owner, "Internal", visibility="internal")
    private = make_diagram(owner, "Private", visibility="private")
    # The stranger can change a diagram of their own; that opens no other.
    make_diagram(stranger, "Theirs")
    seen = _link(owner, internal["uuid"])
    hidden = _link(owner, private["uuid"])
    share(owner, internal["uuid"], reader_row.username, role="editor")

    for who in (reader, stranger):
        # A diagram the account reads but may not change: refused.
        assert _move(who, seen["id"]).status_code == 403
        assert (
            who.delete(f"/v1/entity-links/{seen['id']}", headers=csrf(who)).status_code
            == 403
        )
    # A diagram the account cannot read: the same 404 as no link at all.
    unknown = 2**31 - 1
    for link_id in (hidden["id"], unknown):
        moved = _move(stranger, link_id)
        deleted = stranger.delete(f"/v1/entity-links/{link_id}", headers=csrf(stranger))
        for response in (moved, deleted):
            assert response.status_code == 404
            assert response.json() == {"detail": "Entity link not found"}
    # Nothing moved and nothing went.
    assert _elements(owner, internal["uuid"]) == {seen["id"]: "Gone_1"}
    assert _elements(owner, private["uuid"]) == {hidden["id"]: "Gone_1"}
    # An editor share with diagram.write opens it.
    editor, editor_row = auth_client(role="contributor")
    share(owner, private["uuid"], editor_row.username, role="editor")
    assert ok(_move(editor, hidden["id"]))["element_id"] == "StartEvent_1"


def _lock(client, diagram_uuid):
    return client.post(
        f"/v1/diagrams/{diagram_uuid}/lock",
        json={"ttl_seconds": 600},
        headers=csrf(client),
    )


def _link_writes_under_lock(owner, editor, diagram_uuid) -> dict[str, int]:
    """The status of each element-link write the editor sends while the owner
    holds the diagram's edit lock. Keyed by route, so a write added without
    a check here fails the comparison with the served routes."""
    link = _link(owner, diagram_uuid, "Kept_1")
    created = editor.post(
        f"/v1/diagrams/{diagram_uuid}/entity-links",
        json={"element_id": "Task_9", "label": "Spec", "url": "https://wiki.example/"},
        headers=csrf(editor),
    )
    ok(_lock(owner, diagram_uuid))
    try:
        statuses = {
            "POST /v1/diagrams/{diagram_ref}/entity-links": editor.post(
                f"/v1/diagrams/{diagram_uuid}/entity-links",
                json={
                    "element_id": "Task_2",
                    "label": "Spec",
                    "url": "https://wiki.example/",
                },
                headers=csrf(editor),
            ).status_code,
            "PATCH /v1/entity-links/{link_id}": _move(editor, link["id"]).status_code,
            "DELETE /v1/entity-links/{link_id}": editor.delete(
                f"/v1/entity-links/{ok(created)['id']}", headers=csrf(editor)
            ).status_code,
        }
    finally:
        ok(owner.delete(f"/v1/diagrams/{diagram_uuid}/lock", headers=csrf(owner)))
    return statuses


def _two_editors():
    owner, _ = auth_client(role="contributor")
    editor, editor_row = auth_client(role="contributor")
    diagram = make_diagram(owner)
    share(owner, diagram["uuid"], editor_row.username, role="editor")
    return owner, editor, diagram


def _served_link_writes() -> set[str]:
    return {f"{m} {p}" for m, p in WRITES if "entity-links" in p}


def test_every_link_write_waits_for_anothers_edit_lock(client):
    owner, editor, diagram = _two_editors()
    statuses = _link_writes_under_lock(owner, editor, diagram["uuid"])
    assert set(statuses) == _served_link_writes()
    assert statuses == dict.fromkeys(statuses, 423)
    # The lock holder changes links as before.
    ok(_lock(owner, diagram["uuid"]))
    link = _link(owner, diagram["uuid"])
    assert ok(_move(owner, link["id"]))["element_id"] == "StartEvent_1"


def test_the_lock_check_notices_a_write_that_ignores_the_lock(client, monkeypatch):
    """The check above fails for a link write that forgets the edit lock."""
    owner, editor, diagram = _two_editors()
    monkeypatch.setattr(diagrams, "_ensure_lock_allows_write", lambda *a: None)
    statuses = _link_writes_under_lock(owner, editor, diagram["uuid"])
    assert statuses != dict.fromkeys(statuses, 423)
    assert set(statuses.values()) == {200}


@pytest.mark.parametrize(
    "element_id",
    ["", "   ", "x" * 256, "a b", "Task\x00", "Task\n1", '"><img src=x>', None],
)
def test_a_moved_link_names_its_element_as_a_new_link_does(client, element_id):
    owner, _ = auth_client(role="contributor")
    diagram = make_diagram(owner)
    link = _link(owner, diagram["uuid"])
    created = owner.post(
        f"/v1/diagrams/{diagram['uuid']}/entity-links",
        json={
            "element_id": element_id,
            "label": "Spec",
            "url": "https://wiki.example/",
        },
        headers=csrf(owner),
    )
    moved = _move(owner, link["id"], element_id)
    assert created.status_code in (400, 422), element_id
    assert moved.status_code == created.status_code, element_id
    assert _elements(owner, diagram["uuid"]) == {link["id"]: "Gone_1"}


def test_a_move_names_nothing_but_the_element(client):
    owner, _ = auth_client(role="contributor")
    other = make_diagram(owner, "Other")
    diagram = make_diagram(owner)
    link = _link(owner, diagram["uuid"])
    for body in (
        {},
        {"element_id": "StartEvent_1", "diagram_id": other["id"]},
        {"element_id": "StartEvent_1", "url": "https://elsewhere.example/"},
    ):
        response = owner.patch(
            f"/v1/entity-links/{link['id']}", json=body, headers=csrf(owner)
        )
        assert response.status_code == 422, body
    assert _elements(owner, diagram["uuid"]) == {link["id"]: "Gone_1"}
    assert _elements(owner, other["uuid"]) == {}


def test_signed_out_clients_and_api_tokens_cannot_move_a_link(client, monkeypatch):
    monkeypatch.setattr(settings, "api_tokens_enabled", True)
    admin, admin_row = auth_client(role="admin")
    diagram = make_diagram(admin, visibility="internal", api_access=True)
    link = _link(admin, diagram["uuid"])
    machine = TestClient(peer_wrapper(app), base_url="https://testserver")
    path = f"/v1/entity-links/{link['id']}"
    body = {"element_id": "StartEvent_1"}
    origin = {"Origin": "https://testserver"}

    anonymous = machine.patch(path, json=body, headers=origin)
    assert anonymous.status_code == 401

    issued = admin.post(
        "/v1/admin/api-tokens",
        json={"name": "KEEN", "user_id": str(admin_row.id)},
        headers=csrf(admin),
    )
    token = ok(issued, 201)["token"]
    refused = machine.patch(
        path, json=body, headers={**origin, "Authorization": f"Bearer {token}"}
    )
    assert (refused.status_code, refused.json()) == (
        403,
        {"detail": "API tokens reach only the routes listed for them"},
    )
    assert _elements(admin, diagram["uuid"]) == {link["id"]: "Gone_1"}
