"""Diagram thumbnails: the current version's stored drawing, read under the
diagram read rule, bounded in size, and out of reach of API tokens."""

from __future__ import annotations

import uuid

import pytest
from app.api.routes import thumbnails
from app.core.config import settings
from app.main import app
from fastapi.testclient import TestClient

from tests.conftest import auth_client, peer_wrapper
from tests.support import csrf, make_diagram, make_flowchart, ok, share

HOSTILE_SVG = (
    '<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)" viewBox="0 0 9 9">'
    "<script>alert(2)</script>"
    '<foreignObject><div xmlns="http://www.w3.org/1999/xhtml">x</div></foreignObject>'
    '<rect width="5" height="5" onclick="alert(3)"/><text>Kept</text></svg>'
)


def _thumbnail(client, diagram_ref: str):
    return client.get(f"/v1/diagrams/{diagram_ref}/thumbnail")


def _drawing(text: str) -> str:
    return f'<svg xmlns="http://www.w3.org/2000/svg"><text>{text}</text></svg>'


def test_a_thumbnail_is_the_current_drawing_as_data(client):
    author, _ = auth_client(role="writer")
    diagram = make_flowchart(author, "Order flow", svg_xml=HOSTILE_SVG)
    response = _thumbnail(author, diagram["uuid"])
    body = ok(response)
    assert set(body) == {"uuid", "name", "diagram_type", "svg"}
    assert (body["uuid"], body["name"], body["diagram_type"]) == (
        diagram["uuid"],
        "Order flow",
        "flowchart",
    )
    # The drawing as sanitise_svg stored it: nothing in it acts.
    assert "<text>Kept</text>" in body["svg"]
    for active in ("script", "onload", "onclick", "foreignObject", "alert"):
        assert active not in body["svg"], active
    # Data, never a document: JSON, uncached, under the API's own policy.
    assert response.headers["content-type"] == "application/json"
    assert response.headers["cache-control"] == "no-store"
    assert "sandbox" in response.headers["content-security-policy"]


def test_a_diagram_without_a_drawing_has_no_thumbnail(client):
    author, _ = auth_client(role="writer")
    diagram = make_diagram(author)
    assert ok(_thumbnail(author, diagram["uuid"]))["svg"] is None


def test_the_read_rule_of_the_diagram_applies(client):
    author, _ = auth_client(role="writer")
    reader, reader_user = auth_client(role="viewer")
    private_reader, _ = auth_client(role="engineer")
    admin, _ = auth_client(role="admin")
    private = make_flowchart(author, "Board only", visibility="private")
    internal = make_flowchart(author, "Team", visibility="internal")

    # Unreadable, unknown and malformed references answer the same 404.
    refusals = [
        _thumbnail(reader, private["uuid"]),
        _thumbnail(reader, str(uuid.uuid4())),
        _thumbnail(reader, "1"),
        _thumbnail(reader, private["uuid"].upper()),
    ]
    assert {(r.status_code, r.text) for r in refusals} == {
        (404, '{"detail":"Diagram not found"}')
    }
    assert "<text>Start</text>" in ok(_thumbnail(reader, internal["uuid"]))["svg"]
    # Administrators and holders of diagram.read_private read every diagram.
    for privileged in (admin, private_reader):
        assert ok(_thumbnail(privileged, private["uuid"]))["name"] == "Board only"
    # A share opens it, as it opens the diagram.
    share(author, private["uuid"], reader_user.username)
    assert "<text>Start</text>" in ok(_thumbnail(reader, private["uuid"]))["svg"]


def test_a_deleted_diagram_has_no_thumbnail(client):
    author, _ = auth_client(role="writer")
    diagram = make_flowchart(author)
    ok(author.delete(f"/v1/diagrams/{diagram['uuid']}", headers=csrf(author)))
    assert _thumbnail(author, diagram["uuid"]).status_code == 404


def test_a_drawing_over_the_bound_is_left_out(client, monkeypatch):
    author, _ = auth_client(role="writer")
    # 300,000 characters, each two bytes in UTF-8: the bound counts bytes.
    large = make_flowchart(author, "Large", svg_xml=_drawing("é" * 300_000))
    assert ok(_thumbnail(author, large["uuid"]))["svg"] is None
    small = make_flowchart(author, "Small", svg_xml=_drawing("é" * 10))
    stored = ok(_thumbnail(author, small["uuid"]))["svg"]
    size = len(stored.encode("utf-8"))
    # A drawing at the bound is kept; one byte over is left out.
    monkeypatch.setattr(thumbnails, "MAX_THUMBNAIL_BYTES", size)
    assert ok(_thumbnail(author, small["uuid"]))["svg"] == stored
    monkeypatch.setattr(thumbnails, "MAX_THUMBNAIL_BYTES", size - 1)
    assert ok(_thumbnail(author, small["uuid"]))["svg"] is None


def test_signed_out_callers_and_api_tokens_read_no_thumbnail(client, monkeypatch):
    admin, admin_user = auth_client(role="admin")
    diagram = make_flowchart(admin, visibility="public", api_access=True)
    anonymous = TestClient(peer_wrapper(app), base_url="https://testserver")
    assert _thumbnail(anonymous, diagram["uuid"]).status_code == 401

    # A token reaches only the routes listed for it, even for a diagram whose
    # owner allowed API access.
    monkeypatch.setattr(settings, "api_tokens_enabled", True)
    token = ok(
        admin.post(
            "/v1/admin/api-tokens",
            json={"name": "KEEN", "user_id": str(admin_user.id)},
            headers=csrf(admin),
        ),
        201,
    )["token"]
    machine = TestClient(peer_wrapper(app), base_url="https://testserver")
    bearer = {"Authorization": f"Bearer {token}"}
    assert machine.get(f"/v1/diagrams/{diagram['uuid']}", headers=bearer).is_success
    refused = machine.get(f"/v1/diagrams/{diagram['uuid']}/thumbnail", headers=bearer)
    assert (refused.status_code, refused.json()) == (
        403,
        {"detail": "API tokens reach only the routes listed for them"},
    )


@pytest.mark.parametrize("ref", ["", "00000000-0000-0000-0000-000000000000", "x" * 300])
def test_odd_references_name_no_diagram(client, ref):
    author, _ = auth_client(role="writer")
    response = author.get(f"/v1/diagrams/{ref}/thumbnail")
    assert response.status_code == 404
