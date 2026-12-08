"""The kinds of diagram MIDENA stores, and the one reading of a type a
request, a stored row or a database constraint names.

- ``bpmn``: BPMN 2.0 XML, drawn by bpmn-js.
- ``sequence`` and ``flowchart``: Mermaid-compatible text, drawn by Mermaid.
- ``canvas``: a free-layout drawing, one mxGraph model
  (``app.services.canvas_xml``), drawn by maxGraph and exchanged with
  draw.io.
"""

from __future__ import annotations

DIAGRAM_TYPES: tuple[str, ...] = ("bpmn", "sequence", "flowchart", "canvas")
# The types the AI provider writes: Mermaid text only.
AI_DIAGRAM_TYPES: frozenset[str] = frozenset({"sequence", "flowchart"})

_ALIASES: dict[str, str] = {
    "bpmn": "bpmn",
    "bpmn-js": "bpmn",
    "sequence": "sequence",
    "web-sequence": "sequence",
    "web_sequence": "sequence",
    "websequencediagram": "sequence",
    "websequencediagrams": "sequence",
    "wsd": "sequence",
    "flowchart": "flowchart",
    "flow": "flowchart",
    "mermaid-flowchart": "flowchart",
    "mermaid_flowchart": "flowchart",
    "canvas": "canvas",
    "drawio": "canvas",
    "draw.io": "canvas",
    "mxgraph": "canvas",
}

TYPE_ERROR = "diagram_type must be bpmn, sequence, flowchart or canvas"
AI_TYPE_ERROR = "AI generation is available for sequence diagrams and flowcharts"


def normalise_diagram_type(value: str | None) -> str:
    """The stored type a request or row names; ``ValueError`` for any other."""
    raw = str(value or "bpmn").strip().lower()
    if raw not in _ALIASES:
        raise ValueError(TYPE_ERROR)
    return _ALIASES[raw]


def diagram_type_check(column: str = "diagram_type") -> str:
    """The SQL of a check constraint holding ``column`` to the stored types."""
    listed = ", ".join(f"'{name}'" for name in DIAGRAM_TYPES)
    return f"{column} IN ({listed})"
