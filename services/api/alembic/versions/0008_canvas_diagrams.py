"""Canvas diagrams

Revision ID: 0008_canvas_diagrams
Revises: 0007_diagram_templates
Create Date: 2026-12-08

A fourth diagram type, ``canvas``: a free-layout drawing stored as one
mxGraph model (the form draw.io exchanges). Diagrams and their versions keep
their type in an unconstrained column; drafts and templates hold theirs to
the stored types by a check constraint, which now names ``canvas`` too.

Going back removes canvas drafts and templates, which the earlier constraint
cannot hold; canvas diagrams and their versions stay.
"""

from __future__ import annotations

from typing import Sequence, Union

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "0008_canvas_diagrams"
down_revision: Union[str, None] = "0007_diagram_templates"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

_WITH_CANVAS = "diagram_type IN ('bpmn', 'sequence', 'flowchart', 'canvas')"
_WITHOUT_CANVAS = "diagram_type IN ('bpmn', 'sequence', 'flowchart')"
_CONSTRAINTS = (
    ("diagram_drafts", "ck_diagram_drafts_type"),
    ("diagram_templates", "ck_diagram_templates_type"),
)


def upgrade() -> None:
    for table, name in _CONSTRAINTS:
        op.drop_constraint(name, table, type_="check")
        op.create_check_constraint(name, table, _WITH_CANVAS)


def downgrade() -> None:
    op.execute("DELETE FROM diagram_drafts WHERE diagram_type = 'canvas'")
    op.execute("DELETE FROM diagram_templates WHERE diagram_type = 'canvas'")
    for table, name in _CONSTRAINTS:
        op.drop_constraint(name, table, type_="check")
        op.create_check_constraint(name, table, _WITHOUT_CANVAS)
