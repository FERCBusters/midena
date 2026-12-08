"""Diagram drafts

Revision ID: 0006_diagram_drafts
Revises: 0005_ai_history
Create Date: 2026-12-08

Each person's unsaved work on a diagram is kept as one draft, replaced by
every autosave and removed when they save a version. A draft belongs to its
author alone; the maintenance sweep removes drafts untouched for 90 days.
"""

from __future__ import annotations

from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = "0006_diagram_drafts"
down_revision: Union[str, None] = "0005_ai_history"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table(
        "diagram_drafts",
        sa.Column("id", sa.UUID(), nullable=False),
        sa.Column("diagram_id", sa.Integer(), nullable=False),
        sa.Column("user_id", sa.UUID(), nullable=False),
        sa.Column("base_version_number", sa.Integer(), nullable=False),
        sa.Column("diagram_type", sa.String(length=32), nullable=False),
        sa.Column("source_text", sa.Text(), nullable=False),
        sa.Column("updated_at", sa.DateTime(), nullable=False),
        sa.CheckConstraint(
            "base_version_number >= 1", name="ck_diagram_drafts_base_version"
        ),
        sa.CheckConstraint(
            "diagram_type IN ('bpmn', 'sequence', 'flowchart')",
            name="ck_diagram_drafts_type",
        ),
        sa.ForeignKeyConstraint(["diagram_id"], ["diagrams.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("diagram_id", "user_id", name="uq_diagram_draft_user"),
    )
    op.create_index(
        "ix_diagram_drafts_user_id", "diagram_drafts", ["user_id"], unique=False
    )
    op.create_index(
        "ix_diagram_drafts_updated_at", "diagram_drafts", ["updated_at"], unique=False
    )


def downgrade() -> None:
    op.drop_index("ix_diagram_drafts_updated_at", table_name="diagram_drafts")
    op.drop_index("ix_diagram_drafts_user_id", table_name="diagram_drafts")
    op.drop_table("diagram_drafts")
