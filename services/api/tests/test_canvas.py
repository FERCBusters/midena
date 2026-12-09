"""Canvas diagrams: one mxGraph model held to an allowlist, refused rather
than altered when it breaks a rule, validated in time linear in its size,
and carried through creation, saves, drafts, templates, exports, public
links and API tokens like every other type; AI generation refuses it."""

from __future__ import annotations

import ast
import json
import re
import subprocess
import time
import uuid
from pathlib import Path

import pytest
from alembic import command
from app.api import payloads
from app.api.routes import diagrams
from app.core import diagram_types
from app.core.config import settings
from app.db import models
from app.db.models import AiRequest, DiagramDraft, DiagramTemplate
from app.db.session import Base, SessionLocal, engine
from app.main import app
from app.services import canvas_xml
from app.services.canvas_xml import (
    DEFAULT_CANVAS_XML,
    MAX_CELLS,
    MAX_DEPTH,
    CanvasError,
    validate_canvas_xml,
)
from fastapi import HTTPException
from fastapi.testclient import TestClient
from mosp.security.xml import parse_untrusted_xml
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError

from tests.conftest import auth_client, peer_wrapper
from tests.support import SVG, csrf, make_diagram, ok, share
from tests.test_migrations import _config, _empty_database

MIB = 1024 * 1024
API_ROOT = Path(__file__).resolve().parents[1]
REPO_ROOT = API_ROOT.parents[1]
# The first page of services/ui/tests/fixtures/sample.drawio as the browser's
# import writes it (services/ui/tests/canvas.test.mjs checks it still does).
SAMPLE = (Path(__file__).parent / "fixtures" / "canvas-sample.xml").read_text().strip()


def _model(cells: str = "", root: str = "") -> str:
    return (
        f'<mxGraphModel><root><mxCell id="0"{root} /><mxCell id="1" parent="0" />'
        f"{cells}</root></mxGraphModel>"
    )


def _vertex(cell_id="2", parent="1", style="", value="", extra="", geometry=None):
    attrs = f' style="{style}"' if style else ""
    attrs += f' value="{value}"' if value else ""
    inner = (
        geometry
        if geometry is not None
        else '<mxGeometry x="10" y="20" width="120" height="60" as="geometry" />'
    )
    return f'<mxCell id="{cell_id}" parent="{parent}"{attrs} vertex="1"{extra}>{inner}</mxCell>'


def _validate(xml: str) -> str:
    return validate_canvas_xml(xml, max_bytes=diagrams.MAX_XML_BYTES)


def _refused(xml: str) -> str:
    with pytest.raises(CanvasError) as refused:
        _validate(xml)
    return str(refused.value)


# -- the allowlist ----------------------------------------------------------------


def test_a_drawing_imported_from_draw_io_is_stored_as_given():
    assert _validate(SAMPLE) == SAMPLE
    assert _validate(DEFAULT_CANVAS_XML) == DEFAULT_CANVAS_XML


def test_the_stored_form_is_rebuilt_from_what_was_checked():
    given = (
        '<?xml version="1.0" encoding="UTF-8"?>\n<!-- drawn in MIDENA -->\n'
        "<mxGraphModel>\n  <root>\n    "
        '<mxCell id="0"/>\n    <mxCell id="1" parent="0"/>\n    '
        + _vertex(value="two&#10;lines &lt;b&gt;")
        + "\n  </root>\n</mxGraphModel>\n"
    )
    stored = _validate(given)
    assert stored == _model(_vertex(value="two&#10;lines &lt;b&gt;"))
    assert "<!--" not in stored and "<?xml" not in stored


def test_every_allowlisted_style_key_at_its_bounds_is_accepted():
    entries = [f"{key}=#a1B2c3" for key in canvas_xml.COLOUR_KEYS]
    entries += [f"{key}=1" for key in canvas_xml.FLAG_KEYS]
    entries += [f"{key}={low}" for key, (low, _) in canvas_xml.NUMBER_KEYS.items()]
    entries += [f"{key}={values[-1]}" for key, values in canvas_xml.ENUM_KEYS.items()]
    entries += ["fontFamily=Courier New, monospace", "dashPattern=8 4.5 1"]
    for start in range(0, len(entries), canvas_xml.MAX_STYLE_ENTRIES):
        style = ";".join(entries[start : start + canvas_xml.MAX_STYLE_ENTRIES])
        _validate(_model(_vertex(style=style)))
    highs = ";".join(f"{k}={high}" for k, (_, high) in canvas_xml.NUMBER_KEYS.items())
    _validate(_model(_vertex(style=highs)))


EDGE = (
    '<mxCell id="e" parent="1" edge="1" source="2" target="3">'
    '<mxGeometry relative="1" as="geometry">'
    '<mxPoint x="1" y="2" as="sourcePoint" /><Array as="points"><mxPoint x="5" y="6" />'
    "</Array></mxGeometry></mxCell>"
)


@pytest.mark.parametrize(
    ("xml", "reason"),
    [
        # What the parsing boundary refuses for every XML document.
        (
            '<!DOCTYPE m [<!ENTITY a "aaaa">]><mxGraphModel><root>&a;</root></mxGraphModel>',
            "document type declaration",
        ),
        ('<!DOCTYPE m SYSTEM "file:///etc/passwd">' + _model(), "document type"),
        ('<?xml-stylesheet href="https://evil.example/x"?>' + _model(), "processing"),
        ("<mxGraphModel><root>", "well-formed"),
        ("", "must not be empty"),
        # The document's shape.
        (
            '<mxfile><diagram name="P">' + _model() + "</diagram></mxfile>",
            "single-page",
        ),
        ('<x:mxGraphModel xmlns:x="urn:x"><root/></x:mxGraphModel>', "single-page"),
        (
            '<mxGraphModel dx="10"><root><mxCell id="0"/></root></mxGraphModel>',
            "no attributes",
        ),
        ("<mxGraphModel><root/><root/></mxGraphModel>", "exactly one root"),
        ("<mxGraphModel><root/></mxGraphModel>", "root cell and a layer"),
        ('<mxGraphModel><root><mxCell id="0"/></root></mxGraphModel>', "needs a layer"),
        (_model("<Object/>"), "only mxCell"),
        (
            _model(
                '<UserObject id="u" link="javascript:alert(1)"><mxCell /></UserObject>'
            ),
            "only mxCell",
        ),
        (_model('<object id="o" label="x"><mxCell /></object>'), "only mxCell"),
        (_model(_vertex(extra=' getStyle="x"')), "attribute getStyle is not allowed"),
        (_model(_vertex(extra=' link="https://evil.example"')), "attribute link"),
        (_model(_vertex(extra=' xmlns:x="urn:x" x:y="1"')), "an unknown name"),
        (
            _model(
                _vertex(
                    geometry='<mxGeometry as="geometry"><Object as="__proto__"/></mxGeometry>'
                )
            ),
            "only mxPoint",
        ),
        (_model(_vertex(geometry="<mxGeometry />")), 'as="geometry"'),
        (
            _model(_vertex(geometry='<mxGeometry relative="0" as="geometry" />')),
            "relative",
        ),
        (
            _model(
                _vertex(
                    geometry='<mxGeometry as="geometry" /><mxGeometry as="geometry" />'
                )
            ),
            "at most one",
        ),
        (
            _model(
                _vertex(
                    geometry='<mxGeometry as="geometry"><mxPoint as="__proto__" /></mxGeometry>'
                )
            ),
            "role",
        ),
        (
            _model(
                _vertex(
                    geometry='<mxGeometry as="geometry"><Array as="points"><mxPoint as="offset" /></Array></mxGeometry>'
                )
            ),
            "waypoint takes no role",
        ),
        (
            _model(
                _vertex(
                    geometry='<mxGeometry as="geometry"><Array as="other" /></mxGeometry>'
                )
            ),
            "Array",
        ),
        (
            _model(
                _vertex(
                    geometry='<mxGeometry as="geometry"><mxPoint as="offset"><mxPoint /></mxPoint></mxGeometry>'
                )
            ),
            "holds no elements",
        ),
        (
            _model('<mxCell id="2" parent="1" vertex="1">label text</mxCell>'),
            "text is allowed only",
        ),
        # Numbers: plain, finite and bounded.
        (
            _model(_vertex(geometry='<mxGeometry x="1e9" as="geometry" />')),
            "plain decimal",
        ),
        (
            _model(_vertex(geometry='<mxGeometry x="NaN" as="geometry" />')),
            "plain decimal",
        ),
        (
            _model(_vertex(geometry='<mxGeometry x="Infinity" as="geometry" />')),
            "plain decimal",
        ),
        (
            _model(_vertex(geometry='<mxGeometry x="99999999" as="geometry" />')),
            "out of range",
        ),
        (
            _model(_vertex(geometry='<mxGeometry width="-5" as="geometry" />')),
            "negative",
        ),
        # Styles: known keys with values of their kind.
        (
            _model(_vertex(style="shape=image;image=https://evil.example/t.png")),
            "value of style key shape",
        ),
        (
            _model(_vertex(style="image=data:image/png,AAAA")),
            "style key image is not allowed",
        ),
        (_model(_vertex(style="link=javascript:alert(1)")), "style key link"),
        (_model(_vertex(style="html=1")), "style key html"),
        (_model(_vertex(style="fillColor=url(#x)")), "value of style key fillColor"),
        (_model(_vertex(style="fillColor=red")), "value of style key fillColor"),
        (_model(_vertex(style="fontFamily=javascript:alert(1)")), "fontFamily"),
        (_model(_vertex(style="edgeStyle=alert(1)")), "edgeStyle"),
        (_model(_vertex(style="perimeter=(window.x=1)")), "perimeter"),
        (_model(_vertex(style="shape=mxgraph.aws4.resourceIcon")), "shape"),
        (_model(_vertex(style="fontSize=401")), "fontSize"),
        (_model(_vertex(style="rounded=2")), "rounded"),
        (_model(_vertex(style="ellipse")), "key=value"),
        (_model(_vertex(style="fillColor=#fff;fillColor=#000")), "twice"),
        (_model(_vertex(style="a" * 2001)), "longer than"),
        (_model(_vertex(style=";".join(["rounded=1"] * 61))), "more than 60"),
        # Identifiers and references.
        (_model(_vertex(cell_id="a b")), "an id is"),
        (_model(_vertex(cell_id="x" * 129)), "an id is"),
        (_model(_vertex(cell_id="1")), "used twice"),
        (_model(_vertex(parent="2")), "its own parent"),
        (_model(_vertex(parent="missing")), "not in the canvas"),
        (
            _model(_vertex(cell_id="a", parent="b") + _vertex(cell_id="b", parent="a")),
            "cycle",
        ),
        (_model('<mxCell id="2" />'), "names its parent"),
        (
            _model('<mxCell id="2" parent="1"><mxPoint /></mxCell>'),
            "only an mxGeometry",
        ),
        (_model('<mxCell id="2" parent="a b" />'), "parent must name a cell"),
        (_model('<mxCell id="2" parent="1" vertex="1" edge="1" />'), "not both"),
        (_model('<mxCell id="2" parent="1" vertex="1" source="1" />'), "only an edge"),
        (
            _model(_vertex() + '<mxCell id="e" parent="1" edge="1" source="9" />'),
            "source is not a cell",
        ),
        (
            _model(_vertex() + '<mxCell id="e" parent="1" edge="1" target="0" />'),
            "target is not a cell",
        ),
        (_model(_vertex(extra=' visible="yes"')), "visible"),
        (_model(root=' parent="1"'), "first cell must be the model's root"),
        (_model(_vertex(value="x" * 10_001)), "10000 characters"),
    ],
)
def test_anything_outside_the_allowlist_is_refused_with_its_reason(xml, reason):
    assert reason in _refused(xml)


def test_parent_chains_reach_the_root_within_the_depth_bound():
    chain = "".join(
        _vertex(cell_id=f"n{i}", parent="1" if i == 0 else f"n{i - 1}", geometry="")
        for i in range(MAX_DEPTH - 1)
    )
    _validate(_model(chain))
    deeper = chain + _vertex(cell_id="last", parent=f"n{MAX_DEPTH - 2}", geometry="")
    assert "nest more than" in _refused(_model(deeper))
    # A cycle away from the root is found wherever the walk starts.
    loop = _vertex(cell_id="a", parent="c") + _vertex(cell_id="b", parent="a")
    loop += _vertex(cell_id="c", parent="b") + _vertex(cell_id="d", parent="a")
    assert "cycle" in _refused(_model(_vertex() + loop))


def test_refusals_name_the_rule_without_repeating_the_document():
    hostile_name = "on" + "x" * 5000
    message = _refused(_model(_vertex(extra=f' {hostile_name}="1"')))
    assert len(message) < 120 and "xxxxxxxxxx" not in message
    message = _refused(_model(_vertex(style="fillColor=" + "#" * 3000)))
    assert len(message) < 120


def test_a_canvas_and_its_cells_are_bounded():
    assert "at most 3 MiB" in _refused(_model(_vertex(value="x" * (3 * MIB))))
    many = "".join(
        f'<mxCell id="c{i}" parent="1" vertex="1" />' for i in range(MAX_CELLS)
    )
    assert f"at most {MAX_CELLS} cells" in _refused(_model(many))
    points = "".join('<mxPoint x="1" y="1" />' for _ in range(501))
    geometry = f'<mxGeometry relative="1" as="geometry"><Array as="points">{points}</Array></mxGeometry>'
    assert "500 waypoints" in _refused(_model(_vertex(geometry=geometry)))


def _timed(xml: str) -> float:
    started = time.perf_counter()
    try:
        _validate(xml)
    except CanvasError:
        pass
    return time.perf_counter() - started


def test_the_costliest_canvases_validate_in_linear_time():
    """The largest accepted documents: as many cells as allowed, nested as
    deep as allowed and each with a style, and as few cells as fit with every
    style at its longest; then refused documents that walk the most."""
    style = "rounded=1;fontSize=12.5"
    cells = []
    for i in range(MAX_CELLS - 2):
        parent = "1" if i % (MAX_DEPTH - 1) == 0 else f"c{i - 1}"
        cells.append(
            f'<mxCell id="c{i}" parent="{parent}" style="{style}" vertex="1">'
            '<mxGeometry x="1.5" y="2" width="3" height="4" as="geometry" /></mxCell>'
        )
    widest = _model("".join(cells))
    assert len(widest.encode()) <= 3 * MIB
    long_style = ";".join(
        [f"{key}=1.123456789012" for key in canvas_xml.NUMBER_KEYS]
        + [f"{key}=#a1b2c3d4" for key in sorted(canvas_xml.COLOUR_KEYS)]
        + [f"{key}=1" for key in sorted(canvas_xml.FLAG_KEYS)]
    ).split(";")[: canvas_xml.MAX_STYLE_ENTRIES]
    long_style = ";".join(long_style)
    assert len(long_style) <= canvas_xml.MAX_STYLE_CHARS
    rich = []
    i = 0
    while True:
        cell = (
            f'<mxCell id="r{i}" parent="1" style="{long_style}" value="{"v" * 600}" vertex="1">'
            '<mxGeometry x="1" y="2" width="3" height="4" as="geometry" /></mxCell>'
        )
        if len(_model("".join(rich) + cell).encode()) > 3 * MIB:
            break
        rich.append(cell)
        i += 1
    richest = _model("".join(rich))
    _validate(widest)
    _validate(richest)
    # Refused after the longest walks: one long chain, and one long cycle.
    chain = "".join(
        f'<mxCell id="k{i}" parent="{"1" if i == 0 else f"k{i - 1}"}" vertex="1" />'
        for i in range(MAX_CELLS - 2)
    )
    cycle = "".join(
        f'<mxCell id="k{i}" parent="k{(i + 1) % (MAX_CELLS - 2)}" vertex="1" />'
        for i in range(MAX_CELLS - 2)
    )
    for document in (widest, richest, _model(chain), _model(cycle)):
        assert _timed(document) < 5.0


# -- one home for diagram types --------------------------------------------------


def test_every_place_reads_diagram_types_through_one_function():
    assert (
        payloads.DiagramCreatePayload(name="x", diagram_type="draw.io").diagram_type
        == "canvas"
    )
    assert (
        payloads.DiagramDraftPayload(
            diagram_type="canvas", source_text="x", base_version_number=1
        ).diagram_type
        == "canvas"
    )
    assert diagrams._normalize_diagram_type("mxgraph") == "canvas"
    with pytest.raises(HTTPException) as refused:
        diagrams._normalize_diagram_type("visio")
    assert refused.value.detail == diagram_types.TYPE_ERROR


def _hand_rolled_type_tables(tree: ast.AST) -> list[int]:
    """Lines of dictionaries or sets that spell out diagram-type aliases."""
    aliases = {
        "bpmn-js",
        "web-sequence",
        "web_sequence",
        "mermaid-flowchart",
        "mxgraph",
    }
    found = []
    for node in ast.walk(tree):
        keys = (
            node.keys
            if isinstance(node, ast.Dict)
            else node.elts
            if isinstance(node, ast.Set)
            else []
        )
        if any(isinstance(k, ast.Constant) and k.value in aliases for k in keys):
            found.append(node.lineno)
    return found


def test_no_module_keeps_its_own_table_of_diagram_types():
    home = API_ROOT / "app" / "core" / "diagram_types.py"
    for path in sorted((API_ROOT / "app").rglob("*.py")):
        if path == home:
            continue
        assert _hand_rolled_type_tables(ast.parse(path.read_text())) == [], path
    # The check finds the copy payloads.py and the diagram routes once held.
    copy = 'aliases = {"bpmn": "bpmn", "bpmn-js": "bpmn", "wsd": "sequence"}'
    assert _hand_rolled_type_tables(ast.parse(copy)) == [1]


def test_the_database_holds_drafts_and_templates_to_the_same_types():
    for table in (models.DiagramDraft.__table__, models.DiagramTemplate.__table__):
        checks = [
            str(c.sqltext)
            for c in table.constraints
            if (c.name or "").endswith("_type")
        ]
        assert checks == [diagram_types.diagram_type_check()]
    assert diagram_types.diagram_type_check() == (
        "diagram_type IN ('bpmn', 'sequence', 'flowchart', 'canvas')"
    )
    migration = (
        API_ROOT / "alembic" / "versions" / "0008_canvas_diagrams.py"
    ).read_text()
    assert diagram_types.diagram_type_check() in migration


# -- one parsing boundary for XML ------------------------------------------------

_PARSERS = {
    "fromstring",
    "XML",
    "parse",
    "iterparse",
    "XMLParser",
    "XMLPullParser",
    "ParserCreate",
    "parseString",
}


def _direct_xml_parsing(tree: ast.AST) -> list[int]:
    """Lines that parse XML other than through parse_untrusted_xml."""
    modules = {"ET", "ElementTree", "expat", "minidom", "etree", "pulldom", "sax"}
    found = []
    for node in ast.walk(tree):
        if (
            isinstance(node, ast.Call)
            and isinstance(node.func, ast.Attribute)
            and node.func.attr in _PARSERS
            and isinstance(node.func.value, ast.Name)
            and node.func.value.id in modules
        ):
            found.append(node.lineno)
        if isinstance(node, ast.ImportFrom) and (node.module or "").startswith(
            ("xml.dom", "xml.sax", "lxml", "defusedxml")
        ):
            found.append(node.lineno)
    return found


def test_every_xml_document_is_parsed_through_the_one_boundary():
    for path in sorted((API_ROOT / "app").rglob("*.py")):
        assert _direct_xml_parsing(ast.parse(path.read_text())) == [], path
    # The check finds a parse that skips the boundary.
    assert _direct_xml_parsing(ast.parse("root = ET.fromstring(stored)")) == [1]
    assert _direct_xml_parsing(ast.parse("from xml.dom import minidom")) == [1]


# -- the browser's import keeps to the same allowlist ----------------------------


def test_the_browsers_style_allowlist_is_the_apis():
    script = REPO_ROOT / "services" / "ui" / "public" / "pages" / "canvas-model.js"
    program = (
        "const vm = require('node:vm');"
        "const ctx = { window: {} }; vm.createContext(ctx);"
        f"vm.runInContext(require('node:fs').readFileSync({json.dumps(str(script))}, 'utf8'), ctx);"
        "process.stdout.write(JSON.stringify(ctx.window.MIDENA_CANVAS_MODEL.RULES));"
    )
    shown = subprocess.run(
        ["node", "-e", program], check=True, capture_output=True, text=True, timeout=60
    ).stdout
    browser = json.loads(shown)
    api = canvas_xml.style_rules()
    assert {
        **browser,
        "colourKeys": sorted(browser["colourKeys"]),
        "flagKeys": sorted(browser["flagKeys"]),
    } == api
    # The comparison notices one key that differs, and a different id rule.
    browser["enumKeys"]["shape"].append("image")
    assert browser != api
    assert {**api, "idPattern": "[A-Za-z0-9_.:-]{0,128}"} != api


# -- through the application -----------------------------------------------------


def _canvas(client, name="Network map", **fields) -> dict:
    body = {
        "name": name,
        "diagram_type": "canvas",
        "source_text": SAMPLE,
        "svg_xml": SVG,
        **fields,
    }
    return ok(client.post("/v1/diagrams", json=body, headers=csrf(client)))


def _save(client, diagram_uuid, **body):
    return client.post(
        f"/v1/diagrams/{diagram_uuid}/save", json=body, headers=csrf(client)
    )


def test_a_canvas_is_created_saved_and_read_like_any_diagram(client):
    owner, _ = auth_client(role="contributor")
    blank = ok(
        owner.post(
            "/v1/diagrams",
            json={"name": "Blank", "diagram_type": "canvas"},
            headers=csrf(owner),
        )
    )
    assert blank["diagram_type"] == "canvas"
    assert blank["source_text"] == DEFAULT_CANVAS_XML
    assert blank["svg_xml"] is None

    made = _canvas(owner)
    assert made["source_text"] == SAMPLE
    assert made["svg_xml"].startswith("<svg")
    # A save needs the picture as well as the model.
    edited = SAMPLE.replace("Known fix?", "Fixed before?")
    refused = _save(owner, made["uuid"], diagram_type="canvas", source_text=edited)
    assert refused.status_code == 400
    assert "canvas" in refused.json()["detail"]
    hostile_svg = SVG.replace("<text>", '<text onclick="alert(1)">')
    version = ok(
        _save(
            owner,
            made["uuid"],
            diagram_type="drawio",
            source_text=edited,
            svg_xml=hostile_svg,
        )
    )
    assert version["diagram_type"] == "canvas" and version["version_number"] == 2
    detail = ok(owner.get(f"/v1/diagrams/{made['uuid']}"))
    assert detail["source_text"] == edited and "onclick" not in detail["svg_xml"]
    versions = ok(owner.get(f"/v1/diagrams/{made['uuid']}/versions"))["items"]
    assert {v["diagram_type"] for v in versions} == {"canvas"}

    hostile = _save(
        owner,
        made["uuid"],
        diagram_type="canvas",
        source_text=_model(
            _vertex(style="shape=image;image=https://evil.example/x.png")
        ),
        svg_xml=SVG,
    )
    assert hostile.status_code == 400
    assert "style key shape" in hostile.json()["detail"]

    listed = ok(owner.get("/v1/diagrams?diagram_type=canvas"))["items"]
    assert {d["uuid"] for d in listed} == {blank["uuid"], made["uuid"]}
    assert owner.get("/v1/diagrams?diagram_type=visio").status_code == 400
    clone = ok(owner.post(f"/v1/diagrams/{made['uuid']}/clone", headers=csrf(owner)))
    assert ok(owner.get(f"/v1/diagrams/{clone['uuid']}"))["source_text"] == edited
    history = ok(owner.get(f"/v1/diagrams/{made['uuid']}/changelog"))["items"]
    assert {row["after_state"]["diagram_type"] for row in history} == {"canvas"}


def test_a_canvas_draft_passes_the_same_checks(client):
    owner, _ = auth_client(role="contributor")
    made = _canvas(owner)
    path = f"/v1/diagrams/{made['uuid']}/draft"
    body = {"diagram_type": "canvas", "base_version_number": 1}
    edited = SAMPLE.replace("CMDB", "Asset register")
    ok(owner.put(path, json={**body, "source_text": edited}, headers=csrf(owner)))
    assert ok(owner.get(path))["source_text"] == edited
    refused = owner.put(
        path,
        json={**body, "source_text": _model(_vertex(extra=' getStyle="x"'))},
        headers=csrf(owner),
    )
    assert refused.status_code == 400
    assert ok(owner.get(path))["source_text"] == edited


def test_canvas_templates_are_made_from_source_or_a_readable_canvas(client):
    manager, _ = auth_client(role="template_manager")
    owner, _ = auth_client(role="contributor")
    from_source = ok(
        manager.post(
            "/v1/templates",
            json={"name": "Network", "diagram_type": "canvas", "source_text": SAMPLE},
            headers=csrf(manager),
        )
    )
    assert from_source["diagram_type"] == "canvas" and from_source["svg_xml"] is None
    refused = manager.post(
        "/v1/templates",
        json={
            "name": "Bad",
            "diagram_type": "canvas",
            "source_text": "<mxGraphModel/>",
        },
        headers=csrf(manager),
    )
    assert refused.status_code == 400
    made = _canvas(owner, visibility="internal")
    copied = ok(
        manager.post(
            "/v1/templates",
            json={"name": "Copy", "diagram_ref": made["uuid"]},
            headers=csrf(manager),
        )
    )
    assert copied["diagram_type"] == "canvas" and copied["svg_xml"].startswith("<svg")
    started = ok(
        owner.post(
            "/v1/diagrams",
            json={"name": "From template", "template_id": copied["id"]},
            headers=csrf(owner),
        )
    )
    assert started["diagram_type"] == "canvas"
    assert started["source_text"] == SAMPLE and started["svg_xml"]
    listed = ok(manager.get("/v1/templates?diagram_type=canvas"))["items"]
    assert {t["id"] for t in listed} == {from_source["id"], copied["id"]}


def test_a_canvas_leaves_as_a_draw_io_file_no_browser_renders(client):
    owner, _ = auth_client(role="contributor")
    made = _canvas(owner, name="Service desk")
    for fmt in ("drawio", "source"):
        response = owner.get(f"/v1/diagrams/{made['uuid']}/export/{fmt}")
        assert response.status_code == 200
        assert response.headers["content-type"] == "application/octet-stream"
        assert response.headers["content-disposition"].startswith(
            'attachment; filename="service-desk.drawio"'
        )
        body = response.text
        assert body.startswith(
            '<?xml version="1.0" encoding="UTF-8"?>\n<mxfile host="MIDENA">'
            '<diagram id="midena-page-1" name="Page-1"><mxGraphModel>'
        )
        document = parse_untrusted_xml(body, strict=True, max_bytes=4 * MIB)
        page = document.find("diagram")
        assert page is not None and len(page) == 1
        assert (
            _validate(body[body.index("<mxGraphModel>") : body.index("</diagram>")])
            == SAMPLE
        )
    svg = owner.get(f"/v1/diagrams/{made['uuid']}/export/svg")
    assert svg.headers["content-type"] == "application/octet-stream"
    assert svg.headers["content-disposition"].startswith(
        'attachment; filename="service-desk.svg"'
    )


def test_public_links_show_a_canvas_by_its_saved_picture(client):
    owner, _ = auth_client(role="contributor")
    made = _canvas(owner, visibility="public")
    base = f"/v1/public/diagrams/{made['uuid']}/{made['public_token']}"
    anonymous = TestClient(peer_wrapper(app), base_url="https://testserver")
    shown = ok(anonymous.get(base))
    assert shown["diagram_type"] == "canvas"
    assert shown["svg_xml"].startswith("<svg") and shown["source_text"] == SAMPLE
    source = anonymous.get(f"{base}/source")
    assert source.headers["content-type"] == "application/octet-stream"
    assert "<mxfile" in source.text
    assert anonymous.get(f"{base}/svg").status_code == 200
    assert (
        anonymous.get(f"/v1/public/diagrams/{made['uuid']}/wrong-token").status_code
        == 404
    )


def test_an_api_token_reads_a_canvas_with_its_picture(client, monkeypatch):
    monkeypatch.setattr(settings, "api_tokens_enabled", True)
    admin, _ = auth_client(role="admin")
    owner, _ = auth_client(role="contributor")
    _, reader = auth_client(role="viewer")
    made = _canvas(owner, visibility="private", api_access=True)
    share(owner, made["uuid"], reader.username)
    token = ok(
        admin.post(
            "/v1/admin/api-tokens",
            json={"name": "KEEN", "user_id": str(reader.id)},
            headers=csrf(admin),
        ),
        201,
    )["token"]
    machine = TestClient(peer_wrapper(app), base_url="https://testserver")
    bearer = {"Authorization": f"Bearer {token}"}
    detail = ok(machine.get(f"/v1/diagrams/{made['uuid']}", headers=bearer))
    assert detail["diagram_type"] == "canvas"
    assert detail["svg_xml"].startswith("<svg") and detail["source_text"] == SAMPLE


def test_ai_generation_refuses_canvases_before_asking_the_provider(client, provider):
    seen, _ = provider
    writer, _ = auth_client(role="ai_contributor")
    for kind in ("canvas", "drawio"):
        response = writer.post(
            "/v1/diagram-ai/generate",
            json={"diagram_type": kind, "prompt": "two boxes"},
            headers=csrf(writer),
        )
        assert response.status_code == 422, response.text
    made = _canvas(writer)
    response = writer.post(
        f"/v1/diagrams/{made['uuid']}/ai/generate",
        json={"diagram_type": "canvas", "prompt": "two boxes"},
        headers=csrf(writer),
    )
    assert response.status_code == 422
    assert seen == []
    with SessionLocal() as s:
        assert s.query(AiRequest).count() == 0
    # The route refuses it too, whatever the payload let through.
    with pytest.raises(HTTPException) as refused:
        diagrams._validate_ai_generated_code("canvas", SAMPLE)
    assert refused.value.status_code == 400


def test_a_bpmn_diagram_can_become_a_canvas_by_a_save(client):
    owner, _ = auth_client(role="contributor")
    made = make_diagram(owner)
    ok(
        _save(
            owner, made["uuid"], diagram_type="canvas", source_text=SAMPLE, svg_xml=SVG
        )
    )
    assert ok(owner.get(f"/v1/diagrams/{made['uuid']}"))["diagram_type"] == "canvas"


# -- the migration ---------------------------------------------------------------


def test_the_migration_lets_drafts_and_templates_hold_canvases():
    _empty_database()
    try:
        command.upgrade(_config(), "head")
        with engine.begin() as conn:
            conn.execute(
                text(
                    "INSERT INTO diagram_templates (id, name, diagram_type, source_text,"
                    " created_at, updated_at) VALUES (:id, 'Canvas', 'canvas', :s, now(), now())"
                ),
                {"id": uuid.uuid4(), "s": DEFAULT_CANVAS_XML},
            )
        with pytest.raises(IntegrityError), engine.begin() as conn:
            conn.execute(
                text(
                    "INSERT INTO diagram_templates (id, name, diagram_type, source_text,"
                    " created_at, updated_at) VALUES (:id, 'Visio', 'visio', 'x', now(), now())"
                ),
                {"id": uuid.uuid4()},
            )
        command.downgrade(_config(), "0007_diagram_templates")
        with engine.connect() as conn:
            kinds = set(
                conn.execute(
                    text("SELECT diagram_type FROM diagram_templates")
                ).scalars()
            )
        assert "canvas" not in kinds
        command.upgrade(_config(), "head")
    finally:
        _empty_database()
        Base.metadata.create_all(engine)


def test_the_models_refuse_a_type_the_application_does_not_know(client):
    owner, user = auth_client(role="contributor")
    made = _canvas(owner)
    with SessionLocal() as s:
        diagram_id = (
            s.query(models.Diagram.id)
            .filter(models.Diagram.uuid == uuid.UUID(made["uuid"]))
            .scalar()
        )
        s.add(
            DiagramDraft(
                diagram_id=diagram_id,
                user_id=user.id,
                base_version_number=1,
                diagram_type="visio",
                source_text="x",
            )
        )
        with pytest.raises(IntegrityError):
            s.commit()
        s.rollback()
        s.add(DiagramTemplate(name="Visio", diagram_type="visio", source_text="x"))
        with pytest.raises(IntegrityError):
            s.commit()


def test_style_rules_match_the_patterns_the_validator_uses():
    rules = canvas_xml.style_rules()
    assert re.fullmatch(rules["colourPattern"], "#abc")
    assert not re.fullmatch(rules["colourPattern"], "url(#a)")
    assert rules["patternKeys"]["dashPattern"] == canvas_xml.DASH_PATTERN
