"""Folders: named by UUID as KEEN's document folders are, arranged as a tree
whose parent changes go through MOSP's locked check, and counted with the
same read rule as the diagram listing."""

from __future__ import annotations

import ast
import uuid
from pathlib import Path

from app.db.models import EntityChangelog, Folder
from app.db.session import SessionLocal, engine
from sqlalchemy import event

from tests.support import csrf, make_diagram, ok, signed_in

APP = Path(__file__).resolve().parents[1] / "app"


def _folder(client, name, parent=None, status=200):
    body = {"name": name, "parent_id": parent}
    return ok(client.post("/v1/folders", json=body, headers=csrf(client)), status)


def _patch(client, folder_id, body, status=200):
    response = client.patch(f"/v1/folders/{folder_id}", json=body, headers=csrf(client))
    return ok(response, status)


def _listed(client):
    return ok(client.get("/v1/folders"))


def _names(client, **params):
    return sorted(
        d["name"] for d in ok(client.get("/v1/diagrams", params=params))["items"]
    )


def test_folders_are_named_by_uuid_with_their_parents_uuid(client):
    admin, _ = signed_in()
    top = _folder(admin, "Operations")
    child = _folder(admin, "Onboarding", top["id"])
    assert uuid.UUID(top["id"]) and uuid.UUID(child["id"])
    assert (top["parent_id"], child["parent_id"]) == (None, top["id"])
    assert set(child) == {
        "id",
        "name",
        "parent_id",
        "description",
        "sort_order",
        "diagram_count",
        "created_at",
        "updated_at",
    }
    listed = {f["id"]: f for f in _listed(admin)["items"]}
    assert listed[child["id"]]["parent_id"] == top["id"]
    # A sequential database identifier names no folder.
    with SessionLocal() as s:
        row_id = s.query(Folder.id).filter(Folder.name == "Onboarding").scalar()
    assert (
        admin.patch(f"/v1/folders/{row_id}", json={}, headers=csrf(admin)).status_code
        == 404
    )
    assert (
        admin.delete(f"/v1/folders/{uuid.uuid4()}", headers=csrf(admin)).status_code
        == 404
    )
    assert (
        admin.patch("/v1/folders/not-a-uuid", json={}, headers=csrf(admin)).status_code
        == 404
    )
    # A body naming a folder by number is refused before it reaches a query.
    assert (
        admin.post(
            "/v1/folders", json={"name": "X", "parent_id": row_id}, headers=csrf(admin)
        ).status_code
        == 422
    )


def test_counts_follow_the_listing_read_rule(client):
    admin, _ = signed_in()
    reader, _ = signed_in("viewer")
    folder = _folder(admin, "Secrets")
    make_diagram(admin, "Private plan", folder_id=folder["id"], visibility="private")
    make_diagram(admin, "Shared plan", folder_id=folder["id"], visibility="internal")
    make_diagram(admin, "Loose private", visibility="private")
    make_diagram(admin, "Loose internal", visibility="internal")

    mine = _listed(admin)
    assert (mine["total"], mine["unfiled_count"]) == (4, 2)
    assert [f["diagram_count"] for f in mine["items"] if f["id"] == folder["id"]] == [2]
    # A reader without private access learns nothing of the private diagrams.
    theirs = _listed(reader)
    assert (theirs["total"], theirs["unfiled_count"]) == (2, 1)
    assert [f["diagram_count"] for f in theirs["items"] if f["id"] == folder["id"]] == [
        1
    ]
    assert _names(reader, folder_id=folder["id"]) == ["Shared plan"]
    assert _names(reader, unfiled="true") == ["Loose internal"]


def test_the_listing_filters_by_folder_or_unfiled(client):
    admin, _ = signed_in()
    a = _folder(admin, "A")
    b = _folder(admin, "B", a["id"])
    make_diagram(admin, "In A", folder_id=a["id"])
    make_diagram(admin, "In B", folder_id=b["id"])
    make_diagram(admin, "Nowhere")
    # A folder lists what is filed in it, not in the folders inside it.
    assert _names(admin, folder_id=a["id"]) == ["In A"]
    assert _names(admin, unfiled="true") == ["Nowhere"]
    assert _names(admin, folder_id=str(uuid.uuid4())) == []
    both = admin.get("/v1/diagrams", params={"folder_id": a["id"], "unfiled": "true"})
    assert both.status_code == 400
    assert admin.get("/v1/diagrams", params={"folder_id": "12"}).status_code == 422


def test_diagrams_are_filed_and_unfiled_by_folder_uuid(client):
    admin, _ = signed_in()
    folder = _folder(admin, "Processes")
    diagram = make_diagram(admin, "Intake", folder_id=folder["id"])
    assert (diagram["folder_id"], diagram["folder_name"]) == (folder["id"], "Processes")
    other = _folder(admin, "Archive")
    path = f"/v1/diagrams/{diagram['uuid']}"
    moved = ok(admin.patch(path, json={"folder_id": other["id"]}, headers=csrf(admin)))
    assert (moved["folder_id"], moved["folder_name"]) == (other["id"], "Archive")
    unfiled = ok(admin.patch(path, json={"folder_id": None}, headers=csrf(admin)))
    assert (unfiled["folder_id"], unfiled["folder_name"]) == (None, None)
    # History names the folders by UUID too.
    with SessionLocal() as s:
        moves = (
            s.query(EntityChangelog)
            .filter(
                EntityChangelog.entity_type == "diagram",
                EntityChangelog.action == "updated",
            )
            .order_by(EntityChangelog.changed_at)
            .all()
        )
    assert [(m.before_state["folder_id"], m.after_state["folder_id"]) for m in moves][
        -2:
    ] == [
        (folder["id"], other["id"]),
        (other["id"], None),
    ]
    clone = ok(admin.post(f"{path}/clone", headers=csrf(admin)))
    assert clone["folder_id"] is None
    refiled = ok(
        admin.patch(path, json={"folder_id": folder["id"]}, headers=csrf(admin))
    )
    assert (
        ok(admin.post(f"{path}/clone", headers=csrf(admin)))["folder_id"]
        == refiled["folder_id"]
    )
    # An unknown folder is refused, on create and on update.
    for response in (
        admin.post(
            "/v1/diagrams",
            json={"name": "X", "diagram_type": "bpmn", "folder_id": str(uuid.uuid4())},
            headers=csrf(admin),
        ),
        admin.patch(path, json={"folder_id": str(uuid.uuid4())}, headers=csrf(admin)),
    ):
        assert (response.status_code, response.json()["detail"]) == (
            400,
            "Unknown folder",
        )


def test_a_folder_moves_anywhere_but_inside_itself(client):
    admin, _ = signed_in()
    top = _folder(admin, "Top")
    middle = _folder(admin, "Middle", top["id"])
    leaf = _folder(admin, "Leaf", middle["id"])
    cycle = "Parent relationship would contain a cycle"
    for parent in (top["id"], middle["id"], leaf["id"]):
        assert _patch(admin, top["id"], {"parent_id": parent}, 400)["detail"] == cycle
    assert _patch(admin, top["id"], {"parent_id": str(uuid.uuid4())}, 400)[
        "detail"
    ] == ("Unknown folder")
    moved = _patch(admin, leaf["id"], {"parent_id": None})
    assert moved["parent_id"] is None
    moved = _patch(admin, middle["id"], {"parent_id": leaf["id"]})
    assert moved["parent_id"] == leaf["id"]
    # A rename leaves the folder where it is; a description alone changes nothing else.
    renamed = _patch(admin, middle["id"], {"name": "  Centre   line "})
    assert (renamed["name"], renamed["parent_id"]) == ("Centre line", leaf["id"])
    described = _patch(admin, middle["id"], {"description": "Notes", "sort_order": 3})
    assert (described["name"], described["description"], described["sort_order"]) == (
        "Centre line",
        "Notes",
        3,
    )
    with SessionLocal() as s:
        history = (
            s.query(EntityChangelog)
            .filter(
                EntityChangelog.entity_type == "folder",
                EntityChangelog.action == "updated",
            )
            .order_by(EntityChangelog.changed_at)
            .all()
        )
    assert history[1].after_state["parent_id"] == leaf["id"]


def test_sibling_names_differ_in_more_than_case(client):
    admin, _ = signed_in()
    first = _folder(admin, "Policies")
    taken = "A folder with that name is already here"
    # At the top level, where the database's own constraint sees no clash.
    assert _folder(admin, "POLICIES", status=409)["detail"] == taken
    child = _folder(admin, "Standards", first["id"])
    assert _folder(admin, "standards", first["id"], status=409)["detail"] == taken
    other = _folder(admin, "Standards")
    # Moving next to a folder of the same name is refused, and so is renaming to it.
    assert (
        _patch(admin, other["id"], {"parent_id": first["id"]}, 409)["detail"] == taken
    )
    assert (
        _patch(admin, child["id"], {"name": "policies", "parent_id": None}, 409)[
            "detail"
        ]
        == taken
    )
    # A folder keeps its own name in another case.
    assert _patch(admin, first["id"], {"name": "policies"})["name"] == "policies"
    assert _folder(admin, "   ", status=400)["detail"] == "Folder name is required"


def test_a_folder_with_folders_inside_is_kept_and_its_diagrams_are_unfiled(client):
    admin, _ = signed_in()
    top = _folder(admin, "Top")
    inner = _folder(admin, "Inner", top["id"])
    diagram = make_diagram(admin, "Filed", folder_id=inner["id"])
    refused = admin.delete(f"/v1/folders/{top['id']}", headers=csrf(admin))
    assert (refused.status_code, refused.json()["detail"]) == (
        409,
        "Move the folders inside this folder out first",
    )
    ok(admin.delete(f"/v1/folders/{inner['id']}", headers=csrf(admin)))
    after = ok(admin.get(f"/v1/diagrams/{diagram['uuid']}"))
    assert after["folder_id"] is None
    ok(admin.delete(f"/v1/folders/{top['id']}", headers=csrf(admin)))
    assert _listed(admin)["items"] == []
    with SessionLocal() as s:
        deleted = (
            s.query(EntityChangelog)
            .filter(
                EntityChangelog.entity_type == "folder",
                EntityChangelog.action == "deleted",
            )
            .order_by(EntityChangelog.changed_at)
            .all()
        )
    assert [d.before_state["parent_id"] for d in deleted] == [top["id"], None]


def test_only_folder_managers_change_folders(client):
    admin, _ = signed_in()
    reader, _ = signed_in("contributor")
    folder = _folder(admin, "Mine")
    assert (
        reader.post("/v1/folders", json={"name": "X"}, headers=csrf(reader)).status_code
        == 403
    )
    assert (
        reader.patch(
            f"/v1/folders/{folder['id']}", json={"name": "Y"}, headers=csrf(reader)
        )
    ).status_code == 403
    assert (
        reader.delete(f"/v1/folders/{folder['id']}", headers=csrf(reader)).status_code
        == 403
    )
    manager, _ = signed_in("architect")
    assert _patch(manager, folder["id"], {"name": "Theirs"})["name"] == "Theirs"


def test_parent_changes_take_the_hierarchy_lock_before_reading_parents(client):
    admin, _ = signed_in()
    top = _folder(admin, "Top")
    leaf = _folder(admin, "Leaf")
    statements: list[str] = []

    def record(conn, cursor, statement, parameters, context, executemany):
        statements.append(statement)

    event.listen(engine, "before_cursor_execute", record)
    try:
        _patch(admin, leaf["id"], {"parent_id": top["id"]})
        _patch(admin, leaf["id"], {"name": "Renamed"})
        ok(admin.delete(f"/v1/folders/{leaf['id']}", headers=csrf(admin)))
    finally:
        event.remove(engine, "before_cursor_execute", record)
    locks = [i for i, s in enumerate(statements) if "pg_advisory_xact_lock" in s]
    assert len(locks) == 3
    # Each walk up the tree reads parents only after its lock.
    walks = [
        i
        for i, s in enumerate(statements)
        if s.lstrip().startswith("SELECT folders.parent_id AS folders_parent_id")
    ]
    assert walks and locks[0] < walks[0] < locks[1]


# -- Contract: every parent change goes through MOSP's locked check ---------


def unchecked_parent_writes(source: str, filename: str) -> list[str]:
    """Functions that give a folder a parent without calling validate_parent."""
    found = []
    for fn in ast.walk(ast.parse(source, filename)):
        if not isinstance(fn, ast.FunctionDef | ast.AsyncFunctionDef):
            continue
        writes = False
        checked = False
        for node in ast.walk(fn):
            if isinstance(node, ast.Assign | ast.AugAssign):
                targets = (
                    node.targets if isinstance(node, ast.Assign) else [node.target]
                )
                writes |= any(
                    isinstance(t, ast.Attribute) and t.attr in {"parent", "parent_id"}
                    for t in targets
                )
            if isinstance(node, ast.Call):
                name = getattr(node.func, "id", getattr(node.func, "attr", ""))
                checked |= name == "validate_parent"
                writes |= name == "Folder" and any(
                    k.arg in {"parent", "parent_id"} for k in node.keywords
                )
                # Bulk updates of the parent column.
                writes |= name == "update" and any(
                    isinstance(a, ast.Dict)
                    and any(
                        isinstance(k, ast.Constant) and k.value == "parent_id"
                        for k in a.keys
                    )
                    for a in node.args
                )
        if writes and not checked:
            found.append(f"{filename}:{fn.name}")
    return found


def test_every_folder_parent_change_is_checked_under_the_lock():
    found = []
    for path in sorted(APP.rglob("*.py")):
        found += unchecked_parent_writes(path.read_text(), str(path.relative_to(APP)))
    assert found == []
    # No local copy of the walk survives beside MOSP's.
    assert "_folder_is_descendant" not in (APP / "api/routes/diagrams.py").read_text()


def test_the_contract_refuses_a_hand_rolled_parent_change():
    # The update route as it was: a walk of its own, without the lock.
    before = """
def update_folder(row, payload, db):
    if _folder_is_descendant(db, row.id, payload.parent_id):
        raise HTTPException(400)
    row.parent_id = payload.parent_id
def create_folder(payload):
    return Folder(name="x", parent_id=payload.parent_id)
def bulk(db):
    db.query(Folder).update({"parent_id": None})
def fine(db, row, parent):
    validate_parent(db, Folder, parent.id, row.id)
    row.parent = parent
"""
    assert unchecked_parent_writes(before, "old.py") == [
        "old.py:update_folder",
        "old.py:create_folder",
        "old.py:bulk",
    ]
