"""Diagram templates: read by every signed-in account, managed by holders of
template.manage, copied only from diagrams their maker may read, validated
as diagram creation validates source, and copied into new diagrams."""

from __future__ import annotations

import uuid

import pytest
from alembic import command
from app.api.routes import diagrams
from app.db.models import DiagramTemplate, DiagramVersion, EntityChangelog
from app.db.session import Base, SessionLocal, engine
from app.main import app
from fastapi.testclient import TestClient
from sqlalchemy import text

from tests.conftest import auth_client, peer_wrapper
from tests.support import (
    BPMN,
    FLOWCHART,
    SEQUENCE,
    SVG,
    csrf,
    make_flowchart,
    ok,
)
from tests.test_migrations import _config, _empty_database

HOSTILE_NAME = '<img src=x onerror="alert(1)">Approval'


def _create(client, status=200, **body):
    response = client.post("/v1/templates", json=body, headers=csrf(client))
    return ok(response, status) if status < 300 else response


def _template(client, name="Approval", kind="flowchart", source=FLOWCHART, **extra):
    return _create(client, name=name, diagram_type=kind, source_text=source, **extra)


def _anonymous() -> TestClient:
    anonymous = TestClient(peer_wrapper(app), base_url="https://testserver")
    anonymous.headers["Origin"] = "https://testserver"
    return anonymous


# -- who may do what ----------------------------------------------------------


def test_signed_out_callers_reach_no_template_route(client):
    manager, _ = auth_client(role="template_manager")
    made = _template(manager)
    anonymous = _anonymous()
    assert anonymous.get("/v1/templates").status_code == 401
    assert anonymous.get(f"/v1/templates/{made['id']}").status_code == 401
    for method, path in (
        ("POST", "/v1/templates"),
        ("PATCH", f"/v1/templates/{made['id']}"),
        ("DELETE", f"/v1/templates/{made['id']}"),
    ):
        response = anonymous.request(method, path, json={"name": "X"})
        assert response.status_code in (401, 403), (method, response.text)


def test_every_account_reads_templates_and_only_managers_change_them(client):
    manager, _ = auth_client(role="template_manager")
    admin, _ = auth_client(role="admin")
    viewer, _ = auth_client(role="viewer")
    writer, _ = auth_client(role="contributor")
    made = _template(manager, description="Two paths")
    assert made["created_at"] and uuid.UUID(made["id"])
    by_admin = _template(admin, "Sign-in", "sequence", SEQUENCE)

    for reader in (viewer, writer, manager, admin):
        listed = ok(reader.get("/v1/templates"))
        assert [t["name"] for t in listed["items"]] == ["Approval", "Sign-in"]
        assert set(listed["items"][0]) == {
            "id",
            "name",
            "description",
            "diagram_type",
            "has_preview",
            "updated_at",
        }
        detail = ok(reader.get(f"/v1/templates/{made['id']}"))
        assert detail["source_text"] == FLOWCHART.strip()
        assert detail["svg_xml"] is None

    for outsider in (viewer, writer):
        assert _template(outsider, status=403).status_code == 403
        assert (
            outsider.patch(
                f"/v1/templates/{made['id']}",
                json={"name": "Mine"},
                headers=csrf(outsider),
            ).status_code
            == 403
        )
        assert (
            outsider.delete(
                f"/v1/templates/{made['id']}", headers=csrf(outsider)
            ).status_code
            == 403
        )

    renamed = ok(
        manager.patch(
            f"/v1/templates/{by_admin['id']}",
            json={
                "name": "  Sign-in   with MFA ",
                "description": "Password, then code",
            },
            headers=csrf(manager),
        )
    )
    assert (renamed["name"], renamed["description"]) == (
        "Sign-in with MFA",
        "Password, then code",
    )
    cleared = ok(
        admin.patch(
            f"/v1/templates/{by_admin['id']}",
            json={"description": None},
            headers=csrf(admin),
        )
    )
    assert (cleared["name"], cleared["description"]) == ("Sign-in with MFA", None)
    ok(admin.delete(f"/v1/templates/{made['id']}", headers=csrf(admin)))
    ok(manager.delete(f"/v1/templates/{by_admin['id']}", headers=csrf(manager)))
    assert ok(viewer.get("/v1/templates"))["items"] == []


def test_templates_are_named_by_uuid(client):
    manager, _ = auth_client(role="template_manager")
    for ref in (str(uuid.uuid4()), "not-a-uuid", "1"):
        assert manager.get(f"/v1/templates/{ref}").status_code == 404
        assert (
            manager.patch(
                f"/v1/templates/{ref}", json={"name": "X"}, headers=csrf(manager)
            ).status_code
            == 404
        )
        assert (
            manager.delete(f"/v1/templates/{ref}", headers=csrf(manager)).status_code
            == 404
        )


def test_the_listing_filters_by_type(client):
    manager, _ = auth_client(role="template_manager")
    _template(manager, "Flow")
    _template(manager, "Seq", "sequence", SEQUENCE)
    _template(manager, "Process", "bpmn", BPMN)
    assert [
        t["name"]
        for t in ok(manager.get("/v1/templates?diagram_type=sequence"))["items"]
    ] == ["Seq"]
    assert [
        t["name"] for t in ok(manager.get("/v1/templates?diagram_type=bpmn"))["items"]
    ] == ["Process"]
    assert manager.get("/v1/templates?diagram_type=mermaid").status_code == 400
    assert manager.get("/v1/templates?limit=1000").status_code == 422
    page = ok(manager.get("/v1/templates?limit=1&offset=1"))
    assert (page["total"], [t["name"] for t in page["items"]]) == (3, ["Process"])


# -- what a template may hold -------------------------------------------------


@pytest.mark.parametrize(
    ("kind", "source"),
    [
        ("bpmn", '<!DOCTYPE d [<!ENTITY a "x">]>' + BPMN.split("?>", 1)[1]),
        (
            "bpmn",
            '<?xml-stylesheet href="https://evil.example/x.xsl"?>'
            + BPMN.split("?>", 1)[1],
        ),
        ("bpmn", '<svg xmlns="http://www.w3.org/2000/svg"/>'),
        ("sequence", "Alice->Bob: <img src=x onerror=alert(1)>"),
        ("sequence", "Alice->Bob: \x07"),
        ("flowchart", "flowchart LR\n  A[<script>alert(1)</script>]"),
        ("flowchart", 'flowchart LR\n  click A "javascript:alert(1)"'),
        ("flowchart", "   "),
    ],
)
def test_hostile_sources_are_refused(client, kind, source):
    manager, _ = auth_client(role="template_manager")
    assert _template(manager, kind=kind, source=source, status=400).status_code == 400
    with SessionLocal() as s:
        assert s.query(DiagramTemplate).count() == 0


def test_a_template_is_bounded_and_shaped(client):
    manager, _ = auth_client(role="template_manager")
    long_text = "flowchart LR\n" + "A-->B\n" * (diagrams.MAX_TEXT_SOURCE_CHARS // 6 + 1)
    assert _template(manager, source=long_text, status=413).status_code == 413
    assert _template(manager, name="x" * 121, status=422).status_code == 422
    assert _template(manager, name="   ", status=400).status_code == 400
    assert _template(manager, kind="mermaid", status=422).status_code == 422
    assert _template(manager, description="d" * 4001, status=422).status_code == 422
    # One way to give the source, and only one.
    assert _create(manager, 400, name="Nothing").status_code == 400
    assert (
        _create(manager, 400, name="Half", diagram_type="flowchart").status_code == 400
    )
    admin, _ = auth_client(role="admin")
    diagram = make_flowchart(admin)
    assert (
        _create(
            admin,
            400,
            name="Both",
            diagram_ref=diagram["uuid"],
            diagram_type="flowchart",
            source_text=FLOWCHART,
        ).status_code
        == 400
    )
    assert _create(admin, 422, name="Extra", svg_xml=SVG).status_code == 422


def test_names_are_stored_as_text(client):
    manager, _ = auth_client(role="template_manager")
    made = _template(manager, HOSTILE_NAME, description="<b>bold</b>")
    assert made["name"] == HOSTILE_NAME
    assert (
        ok(manager.get(f"/v1/templates/{made['id']}"))["description"] == "<b>bold</b>"
    )


# -- copied from a diagram ----------------------------------------------------


def test_a_template_copies_a_readable_diagrams_current_version(client):
    author, _ = auth_client(role="contributor")
    manager, _ = auth_client(role="template_manager")
    diagram = make_flowchart(author, visibility="internal")
    made = _create(
        manager,
        name="From the team",
        description="Copied",
        diagram_ref=diagram["uuid"],
    )
    assert (made["diagram_type"], made["source_text"]) == (
        "flowchart",
        FLOWCHART.strip(),
    )
    assert made["has_preview"] is True
    assert "<text>Start</text>" in made["svg_xml"]


def test_a_template_copies_nothing_from_a_diagram_its_maker_cannot_read(client):
    author, _ = auth_client(role="contributor")
    manager, _ = auth_client(role="template_manager")
    private = make_flowchart(author, "Board only", visibility="private")
    for ref in (private["uuid"], str(uuid.uuid4()), "not-a-uuid"):
        response = _create(manager, 404, name="Leak", diagram_ref=ref)
        assert response.status_code == 404, ref
        assert response.json() == {"detail": "Diagram not found"}
    with SessionLocal() as s:
        assert s.query(DiagramTemplate).count() == 0
    # Administrators read every diagram, so they may copy it.
    admin, _ = auth_client(role="admin")
    assert _create(admin, name="Board", diagram_ref=private["uuid"])["name"] == "Board"


def test_a_copied_preview_is_sanitised_again(client):
    author, _ = auth_client(role="contributor")
    admin, _ = auth_client(role="admin")
    diagram = make_flowchart(author, visibility="internal")
    # A drawing stored before today's allowlist, say.
    with SessionLocal() as s:
        s.query(DiagramVersion).update(
            {
                "svg_xml": '<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)">'
                "<script>alert(2)</script><text>Kept</text></svg>"
            }
        )
        s.commit()
    made = _create(admin, name="Old drawing", diagram_ref=diagram["uuid"])
    assert "<text>Kept</text>" in made["svg_xml"]
    for bad in ("onload", "<script"):
        assert bad not in made["svg_xml"]


# -- creating a diagram from a template ---------------------------------------


def _from_template(client, template_id, status=200, **body):
    response = client.post(
        "/v1/diagrams",
        json={"name": "From template", "template_id": template_id, **body},
        headers=csrf(client),
    )
    return ok(response, status) if status < 300 else response


def test_a_diagram_starts_from_a_templates_type_source_and_preview(client):
    author, _ = auth_client(role="contributor")
    admin, _ = auth_client(role="admin")
    source = make_flowchart(author, visibility="internal")
    template = _create(admin, name="Flow", diagram_ref=source["uuid"])
    writer, _ = auth_client(role="writer")

    made = _from_template(writer, template["id"], diagram_type="flowchart")
    assert made["diagram_type"] == "flowchart"
    assert made["source_text"] == FLOWCHART.strip()
    assert "<text>Start</text>" in made["svg_xml"]
    assert made["current_version_number"] == 1
    assert made["visibility"] == "private"

    bpmn = _template(admin, "Process", "bpmn", BPMN)
    made = _from_template(writer, bpmn["id"])
    assert (made["diagram_type"], made["bpmn_xml"]) == ("bpmn", BPMN.strip())
    assert made["svg_xml"] is None

    # Deleting the template leaves the diagrams made from it as they are.
    ok(admin.delete(f"/v1/templates/{bpmn['id']}", headers=csrf(admin)))
    assert ok(writer.get(f"/v1/diagrams/{made['uuid']}"))["bpmn_xml"] == BPMN.strip()


def test_starting_from_a_template_needs_diagram_write(client):
    admin, _ = auth_client(role="admin")
    viewer, _ = auth_client(role="viewer")
    manager, _ = auth_client(role="template_manager")
    template = _template(admin)
    for account in (viewer, manager):
        assert _from_template(account, template["id"], 403).status_code == 403


def test_a_template_and_explicit_source_conflict(client):
    admin, _ = auth_client(role="admin")
    template = _template(admin)
    for field, value in (
        ("flowchart_text", FLOWCHART),
        ("source_text", FLOWCHART),
        ("bpmn_xml", BPMN),
        ("sequence_text", SEQUENCE),
        ("svg_xml", SVG),
    ):
        response = _from_template(admin, template["id"], 400, **{field: value})
        assert response.status_code == 400, field
    assert (
        _from_template(admin, template["id"], 400, diagram_type="bpmn").status_code
        == 400
    )
    assert _from_template(admin, str(uuid.uuid4()), 400).status_code == 400
    assert _from_template(admin, "not-a-uuid", 422).status_code == 422
    with SessionLocal() as s:
        assert s.execute(text("SELECT count(*) FROM diagrams")).scalar() == 0


def test_a_tampered_template_is_refused_when_used(client):
    admin, _ = auth_client(role="admin")
    template = _template(admin)
    with SessionLocal() as s:
        s.query(DiagramTemplate).update(
            {"source_text": "flowchart LR\n  A[<script>alert(1)</script>]"}
        )
        s.commit()
    assert _from_template(admin, template["id"], 400).status_code == 400


# -- history ------------------------------------------------------------------


def test_template_changes_are_in_the_entity_changelog(client):
    admin, _ = auth_client(role="admin")
    made = _template(admin, "Approval")
    ok(
        admin.patch(
            f"/v1/templates/{made['id']}",
            json={"name": "Approvals"},
            headers=csrf(admin),
        )
    )
    ok(admin.delete(f"/v1/templates/{made['id']}", headers=csrf(admin)))
    listed = ok(admin.get("/v1/admin/entity-changelog?entity_type=diagram_template"))
    entries = sorted(listed["items"], key=lambda e: e["changed_at"])
    assert [e["action"] for e in entries] == ["created", "updated", "deleted"]
    assert {e["entity_ref"] for e in entries} == {made["id"]}
    assert entries[1]["summary"] == "Updated Name"
    assert entries[0]["summary"] == "Diagram template created"
    # The history keeps what a template is called, never its content.
    with SessionLocal() as s:
        for row in s.query(EntityChangelog):
            assert "source_text" not in (row.after_state or {})
            assert "svg_xml" not in (row.after_state or {})


# -- the starters every installation gets ------------------------------------


def test_the_migration_seeds_three_valid_starters():
    _empty_database()
    try:
        command.upgrade(_config(), "head")
        with engine.connect() as conn:
            rows = conn.execute(
                text(
                    "SELECT name, diagram_type, source_text, svg_xml,"
                    " created_by_user_id FROM diagram_templates ORDER BY name"
                )
            ).all()
        assert [(row.name, row.diagram_type) for row in rows] == [
            ("Approval flow", "flowchart"),
            ("Sign-in sequence", "sequence"),
            ("Simple process", "bpmn"),
        ]
        for row in rows:
            assert row.svg_xml is None and row.created_by_user_id is None
            assert diagrams._validate_source(row.diagram_type, row.source_text)
        flow = rows[0].source_text
        assert "|Approve|" in flow and "|Reject|" in flow
        process = rows[2].source_text
        for element in ("startEvent", "task", "endEvent", "BPMNShape", "BPMNEdge"):
            assert element in process, element
        command.downgrade(_config(), "0006_diagram_drafts")
        with engine.connect() as conn:
            assert (
                conn.execute(
                    text("SELECT to_regclass('public.diagram_templates')")
                ).scalar()
                is None
            )
    finally:
        _empty_database()
        Base.metadata.create_all(engine)
