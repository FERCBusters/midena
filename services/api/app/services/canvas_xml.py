"""Canvas diagrams: one mxGraph model, the form draw.io and maxGraph exchange,
held to a strict allowlist before it is stored.

A canvas version's source is a single page::

    <mxGraphModel><root>
      <mxCell id="0"/>                         the model's root cell
      <mxCell id="1" parent="0"/>              a layer
      <mxCell id="2" parent="1" vertex="1" value="Text" style="k=v;...">
        <mxGeometry x=".." y=".." width=".." height=".." as="geometry"/>
      </mxCell>
      <mxCell id="3" parent="1" edge="1" source="2" target="..">
        <mxGeometry relative="1" as="geometry">
          <mxPoint x=".." y=".." as="sourcePoint"/>
          <Array as="points"><mxPoint x=".." y=".."/></Array>
        </mxGeometry>
      </mxCell>
    </root></mxGraphModel>

The browser's codec assigns every attribute it reads to the object it builds,
so an attribute named like one of its methods breaks the drawing for every
reader; a style can name pictures to fetch, links to follow or HTML to
render. So nothing outside the allowlist below is stored: no other element
or attribute, no namespace, text only in labels, every number finite and
bounded, every style entry a known key with a value of its kind (colours as
hex or ``none``, shapes from maxGraph's built-in set, no ``url(``, no
images, links or HTML). Identifiers are unique and bounded, every reference
names a cell, and every parent chain reaches the root cell without a cycle.
A document breaking any rule is refused with a message naming the rule,
never silently changed. The browser's import (pages/canvas-model.js) brings
draw.io files to this form first and reports what it had to leave out.

Every check is a single pass over the document or over one bounded value, so
validation time is linear in the document's size
(tests/test_canvas.py times the costliest accepted document).

The stored text is the document rebuilt from its parsed tree, so what is
stored is exactly what was checked: no XML declaration, comments or
whitespace between elements.
"""

from __future__ import annotations

import math
import re
from xml.etree import ElementTree as ET

from mosp.security.xml import parse_untrusted_xml

MAX_CELLS = 20_000
MAX_POINTS = 500
MAX_LABEL_CHARS = 10_000
MAX_STYLE_CHARS = 2_000
MAX_STYLE_ENTRIES = 60
# How many cells deep a drawing may nest (layers, containers, labels).
MAX_DEPTH = 100
# Coordinates and sizes, in drawing units.
MAX_COORDINATE = 10_000_000

DEFAULT_CANVAS_XML = (
    '<mxGraphModel><root><mxCell id="0" /><mxCell id="1" parent="0" />'
    "</root></mxGraphModel>"
)

# A cell id: pages/canvas-model.js holds the same rule (style_rules shares it).
ID_PATTERN = r"[A-Za-z0-9_.:-]{1,128}"
_ID = re.compile(ID_PATTERN)
# Plain decimals only: no exponent, no infinity, no NaN.
_NUMBER = re.compile(r"-?(?:\d{1,8}(?:\.\d{1,12})?|\.\d{1,12})")
_STYLE_KEY = re.compile(r"[A-Za-z]{1,40}")

# The style allowlist, shared with the browser's import: pages/canvas-model.js
# holds the same rules, and tests/test_canvas.py checks they agree.
COLOUR_PATTERN = r"#(?:[0-9a-fA-F]{3,4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})|none"
FONT_PATTERN = r"[A-Za-z0-9 ,_-]{1,100}"
DASH_PATTERN = r"\d{1,4}(?:\.\d{1,3})?(?: \d{1,4}(?:\.\d{1,3})?){0,15}"

COLOUR_KEYS = frozenset(
    {
        "fillColor",
        "strokeColor",
        "fontColor",
        "gradientColor",
        "labelBackgroundColor",
        "labelBorderColor",
        "swimlaneFillColor",
        "separatorColor",
    }
)
FLAG_KEYS = frozenset(
    {
        "rounded",
        "dashed",
        "shadow",
        "glass",
        "curved",
        "horizontal",
        "flipH",
        "flipV",
        "absoluteArcSize",
        "startFill",
        "endFill",
        "orthogonalLoop",
        "exitPerimeter",
        "entryPerimeter",
        "swimlaneLine",
        "resizable",
        "movable",
        "deletable",
        "editable",
        "rotatable",
        "bendable",
        "cloneable",
        "foldable",
        "pointerEvents",
        "noLabel",
    }
)
NUMBER_KEYS: dict[str, tuple[float, float]] = {
    "rotation": (-360, 360),
    "opacity": (0, 100),
    "fillOpacity": (0, 100),
    "strokeOpacity": (0, 100),
    "textOpacity": (0, 100),
    "strokeWidth": (0, 100),
    "fontSize": (1, 400),
    "fontStyle": (0, 15),
    "spacing": (-10_000, 10_000),
    "spacingTop": (-10_000, 10_000),
    "spacingBottom": (-10_000, 10_000),
    "spacingLeft": (-10_000, 10_000),
    "spacingRight": (-10_000, 10_000),
    "labelPadding": (-10_000, 10_000),
    "margin": (-10_000, 10_000),
    "startSize": (0, 10_000),
    "endSize": (0, 10_000),
    "arcSize": (0, 10_000),
    "jettySize": (0, 10_000),
    "labelWidth": (0, 100_000),
    "perimeterSpacing": (-1_000, 1_000),
    "sourcePerimeterSpacing": (-1_000, 1_000),
    "targetPerimeterSpacing": (-1_000, 1_000),
    "exitX": (-10, 10),
    "exitY": (-10, 10),
    "entryX": (-10, 10),
    "entryY": (-10, 10),
    "exitDx": (-100_000, 100_000),
    "exitDy": (-100_000, 100_000),
    "entryDx": (-100_000, 100_000),
    "entryDy": (-100_000, 100_000),
}
_MARKERS = (
    "none",
    "classic",
    "classicThin",
    "block",
    "blockThin",
    "open",
    "openThin",
    "oval",
    "diamond",
    "diamondThin",
)
ENUM_KEYS: dict[str, tuple[str, ...]] = {
    # maxGraph's built-in shapes that draw nothing from outside the model.
    "shape": (
        "rectangle",
        "ellipse",
        "doubleEllipse",
        "rhombus",
        "triangle",
        "hexagon",
        "cylinder",
        "cloud",
        "actor",
        "swimlane",
        "line",
        "arrow",
        "connector",
        "arrowConnector",
    ),
    "perimeter": (
        "rectanglePerimeter",
        "ellipsePerimeter",
        "rhombusPerimeter",
        "trianglePerimeter",
        "hexagonPerimeter",
    ),
    "edgeStyle": (
        "elbowEdgeStyle",
        "entityRelationEdgeStyle",
        "loopEdgeStyle",
        "manhattanEdgeStyle",
        "orthogonalEdgeStyle",
        "segmentEdgeStyle",
        "sideToSideEdgeStyle",
        "topToBottomEdgeStyle",
    ),
    "startArrow": _MARKERS,
    "endArrow": _MARKERS,
    "align": ("left", "center", "right"),
    "verticalAlign": ("top", "middle", "bottom"),
    "labelPosition": ("left", "center", "right"),
    "verticalLabelPosition": ("top", "middle", "bottom"),
    "whiteSpace": ("wrap", "nowrap"),
    "overflow": ("visible", "hidden", "fill", "width"),
    "direction": ("north", "south", "east", "west"),
    "gradientDirection": ("north", "south", "east", "west"),
    "elbow": ("horizontal", "vertical"),
    "textDirection": ("auto", "ltr", "rtl"),
    "aspect": ("fixed", "variable"),
}
PATTERN_KEYS: dict[str, str] = {
    "fontFamily": FONT_PATTERN,
    "dashPattern": DASH_PATTERN,
}

_COLOUR = re.compile(COLOUR_PATTERN)
_PATTERNS = {key: re.compile(pattern) for key, pattern in PATTERN_KEYS.items()}

CELL_ATTRIBUTES = frozenset(
    {
        "id",
        "parent",
        "value",
        "style",
        "vertex",
        "edge",
        "source",
        "target",
        "connectable",
        "visible",
        "collapsed",
    }
)
_CELL_FLAGS = ("vertex", "edge", "connectable", "visible", "collapsed")
GEOMETRY_ATTRIBUTES = frozenset({"x", "y", "width", "height", "relative", "as"})
POINT_ROLES = frozenset({"sourcePoint", "targetPoint", "offset"})


class CanvasError(ValueError):
    """A canvas document refused, with a message safe to show its author."""


def style_rules() -> dict:
    """The style allowlist and the cell id rule as data, as
    pages/canvas-model.js holds them."""
    return {
        "idPattern": ID_PATTERN,
        "colourPattern": COLOUR_PATTERN,
        "colourKeys": sorted(COLOUR_KEYS),
        "flagKeys": sorted(FLAG_KEYS),
        "numberKeys": {key: list(bounds) for key, bounds in NUMBER_KEYS.items()},
        "enumKeys": {key: list(values) for key, values in ENUM_KEYS.items()},
        "patternKeys": dict(PATTERN_KEYS),
    }


def _number(value: str, where: str) -> float:
    if not _NUMBER.fullmatch(value):
        raise CanvasError(f"{where} must be a plain decimal number")
    number = float(value)
    if not math.isfinite(number) or abs(number) > MAX_COORDINATE:
        raise CanvasError(f"{where} is out of range")
    return number


def _check_style(style: str, where: str) -> None:
    if len(style) > MAX_STYLE_CHARS:
        raise CanvasError(
            f"{where}: the style is longer than {MAX_STYLE_CHARS} characters"
        )
    entries = [entry for entry in style.split(";") if entry]
    if len(entries) > MAX_STYLE_ENTRIES:
        raise CanvasError(
            f"{where}: the style has more than {MAX_STYLE_ENTRIES} entries"
        )
    seen: set[str] = set()
    for entry in entries:
        key, sep, value = entry.partition("=")
        if not sep or not _STYLE_KEY.fullmatch(key):
            raise CanvasError(f"{where}: every style entry must be key=value")
        if key in seen:
            raise CanvasError(f"{where}: the style names {key} twice")
        seen.add(key)
        if key in COLOUR_KEYS:
            good = bool(_COLOUR.fullmatch(value))
        elif key in FLAG_KEYS:
            good = value in ("0", "1")
        elif key in NUMBER_KEYS:
            low, high = NUMBER_KEYS[key]
            good = bool(_NUMBER.fullmatch(value)) and low <= float(value) <= high
        elif key in ENUM_KEYS:
            good = value in ENUM_KEYS[key]
        elif key in _PATTERNS:
            good = bool(_PATTERNS[key].fullmatch(value))
        else:
            raise CanvasError(f"{where}: the style key {key} is not allowed")
        if not good:
            raise CanvasError(f"{where}: the value of style key {key} is not allowed")


def _check_attributes(element: ET.Element, allowed: frozenset[str], where: str) -> None:
    for name in element.attrib:
        if name not in allowed:
            shown = name if _STYLE_KEY.fullmatch(name) else "an unknown name"
            raise CanvasError(f"{where}: the attribute {shown} is not allowed")


def _no_text(element: ET.Element, where: str) -> None:
    if (element.text or "").strip() or (element.tail or "").strip():
        raise CanvasError(f"{where}: text is allowed only in labels")
    element.text = None
    element.tail = None


def _check_point(point: ET.Element, roles: frozenset[str] | None, where: str) -> None:
    if point.tag != "mxPoint":
        raise CanvasError(f"{where}: only mxPoint elements are allowed here")
    _no_text(point, where)
    if len(point):
        raise CanvasError(f"{where}: a point holds no elements")
    _check_attributes(point, frozenset({"x", "y", "as"}), where)
    role = point.get("as")
    if roles is None:
        if role is not None:
            raise CanvasError(f"{where}: a waypoint takes no role")
    elif role not in roles:
        raise CanvasError(f"{where}: a point's role must be one of {sorted(roles)}")
    for axis in ("x", "y"):
        if axis in point.attrib:
            _number(point.attrib[axis], f"{where}: {axis}")


def _check_geometry(geometry: ET.Element, where: str) -> None:
    if geometry.tag != "mxGeometry":
        raise CanvasError(f"{where}: a cell holds only an mxGeometry element")
    _no_text(geometry, where)
    _check_attributes(geometry, GEOMETRY_ATTRIBUTES, where)
    if geometry.get("as") != "geometry":
        raise CanvasError(f'{where}: the geometry must say as="geometry"')
    if geometry.get("relative", "1") != "1":
        raise CanvasError(f'{where}: relative must be "1" when given')
    for name in ("x", "y", "width", "height"):
        if name in geometry.attrib:
            number = _number(geometry.attrib[name], f"{where}: {name}")
            if name in ("width", "height") and number < 0:
                raise CanvasError(f"{where}: {name} must not be negative")
    lists = 0
    for child in geometry:
        if child.tag == "Array":
            lists += 1
            _no_text(child, where)
            if child.attrib != {"as": "points"} or lists > 1:
                raise CanvasError(f'{where}: one Array as="points" is allowed')
            if len(child) > MAX_POINTS:
                raise CanvasError(f"{where}: more than {MAX_POINTS} waypoints")
            for point in child:
                _check_point(point, None, where)
        else:
            _check_point(child, POINT_ROLES, where)


def _check_depths(parents: dict[str, str | None]) -> None:
    """Every parent chain reaches the root without a cycle, within MAX_DEPTH.

    Each cell's depth is found once: a walk stops at the first cell whose
    depth is known, so the whole check is linear in the number of cells.
    """
    depth: dict[str, int] = {}
    for start in parents:
        path: list[str] = []
        on_path: set[str] = set()
        cell: str | None = start
        while cell is not None and cell not in depth:
            if cell in on_path:
                raise CanvasError("the cells' parents form a cycle")
            on_path.add(cell)
            path.append(cell)
            cell = parents[cell]
        base = depth[cell] if cell is not None else -1
        for offset, member in enumerate(reversed(path), start=1):
            depth[member] = base + offset
            if depth[member] > MAX_DEPTH:
                raise CanvasError(f"cells nest more than {MAX_DEPTH} deep")


def validate_canvas_xml(source: str | None, *, max_bytes: int) -> str:
    """The stored form of a canvas document, or ``CanvasError``."""
    value = (source or "").strip()
    if not value:
        raise CanvasError("Canvas XML must not be empty")
    try:
        root = parse_untrusted_xml(value, strict=True, max_bytes=max_bytes)
    except ET.ParseError:
        raise CanvasError(
            f"Canvas XML must be well-formed, at most {max_bytes // (1024 * 1024)} MiB, "
            "and hold no document type declaration or processing instruction"
        ) from None
    if root.tag != "mxGraphModel":
        raise CanvasError("Expected a single-page mxGraphModel document")
    _no_text(root, "mxGraphModel")
    if root.attrib:
        raise CanvasError("mxGraphModel takes no attributes")
    if len(root) != 1 or root[0].tag != "root" or root[0].attrib:
        raise CanvasError("mxGraphModel must hold exactly one root element")
    cells = list(root[0])
    _no_text(root[0], "root")
    if len(cells) > MAX_CELLS:
        raise CanvasError(f"A canvas holds at most {MAX_CELLS} cells")
    parents: dict[str, str | None] = {}
    edges: list[tuple[str, ET.Element]] = []
    for index, cell in enumerate(cells, start=1):
        where = f"cell {index}"
        if cell.tag != "mxCell":
            raise CanvasError(f"{where}: only mxCell elements are allowed in root")
        _no_text(cell, where)
        _check_attributes(cell, CELL_ATTRIBUTES, where)
        cell_id = cell.get("id", "")
        if not _ID.fullmatch(cell_id):
            raise CanvasError(
                f"{where}: an id is 1 to 128 letters, digits, '_', '.', ':' or '-'"
            )
        if cell_id in parents:
            raise CanvasError(f"{where}: the id {cell_id} is used twice")
        for flag in _CELL_FLAGS:
            if cell.get(flag, "0") not in ("0", "1"):
                raise CanvasError(f'{where}: {flag} must be "0" or "1"')
        is_vertex = cell.get("vertex") == "1"
        is_edge = cell.get("edge") == "1"
        if is_vertex and is_edge:
            raise CanvasError(f"{where}: a cell is a vertex or an edge, not both")
        for ref in ("parent", "source", "target"):
            if ref in cell.attrib and not _ID.fullmatch(cell.attrib[ref]):
                raise CanvasError(f"{where}: {ref} must name a cell by its id")
        if not is_edge and ("source" in cell.attrib or "target" in cell.attrib):
            raise CanvasError(f"{where}: only an edge has a source or target")
        if len(cell.get("value", "")) > MAX_LABEL_CHARS:
            raise CanvasError(
                f"{where}: a label holds at most {MAX_LABEL_CHARS} characters"
            )
        if "style" in cell.attrib:
            _check_style(cell.attrib["style"], where)
        if len(cell) > 1:
            raise CanvasError(f"{where}: a cell holds at most one mxGeometry")
        for geometry in cell:
            _check_geometry(geometry, where)
        parent = cell.get("parent")
        if index == 1:
            if parent is not None or is_vertex or is_edge or len(cell):
                raise CanvasError(
                    "the first cell must be the model's root: no parent, shape or geometry"
                )
        elif parent is None:
            raise CanvasError(f"{where}: every cell but the first names its parent")
        elif parent == cell_id:
            raise CanvasError(f"{where}: a cell cannot be its own parent")
        parents[cell_id] = parent
        if is_edge:
            edges.append((where, cell))
    if not parents:
        raise CanvasError("A canvas needs its root cell and a layer")
    root_id = next(iter(parents))
    for cell_id, parent in parents.items():
        if parent is not None and parent not in parents:
            raise CanvasError(f"the parent of cell {cell_id} is not in the canvas")
    if not any(parent == root_id for parent in parents.values()):
        raise CanvasError("A canvas needs a layer: a cell whose parent is the root")
    for where, cell in edges:
        for ref in ("source", "target"):
            end = cell.get(ref)
            if end is not None and (end not in parents or end == root_id):
                raise CanvasError(f"{where}: the {ref} is not a cell of the canvas")
    _check_depths(parents)
    return ET.tostring(root, encoding="unicode")


def drawio_file(model_xml: str) -> str:
    """A stored canvas as a draw.io file: its one page, uncompressed. The
    stored text is the canonical document validate_canvas_xml returned, so it
    goes in whole, unparsed."""
    return (
        '<?xml version="1.0" encoding="UTF-8"?>\n'
        '<mxfile host="MIDENA"><diagram id="midena-page-1" name="Page-1">'
        f"{model_xml}</diagram></mxfile>\n"
    )
