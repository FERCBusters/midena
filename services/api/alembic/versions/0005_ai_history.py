"""AI history

Revision ID: 0005_ai_history
Revises: 0004_diagram_api_access
Create Date: 2026-12-08

Every request for AI generation that reaches the provider is recorded: the
prompt, the earlier chat turns and the diagram source sent, what came back
and how it ended. Its owner and administrators read it. The one settings row
keeps requests 30 days to begin with; an administrator changes that, or keeps
them until their owner deletes them.
"""

from __future__ import annotations

from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

# revision identifiers, used by Alembic.
revision: str = "0005_ai_history"
down_revision: Union[str, None] = "0004_diagram_api_access"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table(
        "ai_requests",
        sa.Column("id", sa.UUID(), nullable=False),
        sa.Column("user_id", sa.UUID(), nullable=False),
        sa.Column("diagram_id", sa.Integer(), nullable=True),
        sa.Column("diagram_type", sa.String(length=32), nullable=False),
        sa.Column("prompt", sa.Text(), nullable=False),
        sa.Column(
            "earlier_messages",
            postgresql.JSONB(astext_type=sa.Text()),
            nullable=False,
        ),
        sa.Column("current_source", sa.Text(), nullable=True),
        sa.Column("answer", sa.Text(), nullable=True),
        sa.Column("model", sa.String(length=200), nullable=False),
        sa.Column("outcome", sa.String(length=16), nullable=False),
        sa.Column("detail", sa.String(length=300), nullable=True),
        sa.Column("tokens", sa.Integer(), nullable=True),
        sa.Column("duration_ms", sa.Integer(), nullable=False),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.CheckConstraint(
            "outcome IN ('ok', 'refused', 'failed')", name="ck_ai_requests_outcome"
        ),
        sa.CheckConstraint(
            "tokens IS NULL OR tokens > 0", name="ck_ai_requests_tokens"
        ),
        sa.CheckConstraint("duration_ms >= 0", name="ck_ai_requests_duration"),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["diagram_id"], ["diagrams.id"], ondelete="SET NULL"),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index(
        "ix_ai_requests_user_created", "ai_requests", ["user_id", "created_at"]
    )
    op.create_index("ix_ai_requests_created", "ai_requests", ["created_at"])
    op.create_index("ix_ai_requests_diagram_id", "ai_requests", ["diagram_id"])

    op.create_table(
        "ai_history_settings",
        sa.Column("id", sa.Integer(), autoincrement=False, nullable=False),
        sa.Column("retention_days", sa.Integer(), nullable=True),
        sa.Column("updated_at", sa.DateTime(), nullable=False),
        sa.Column("updated_by_user_id", sa.UUID(), nullable=True),
        sa.CheckConstraint("id = 1", name="ck_ai_history_settings_singleton"),
        sa.CheckConstraint(
            "retention_days IS NULL "
            "OR (retention_days >= 1 AND retention_days <= 3650)",
            name="ck_ai_history_settings_retention_days",
        ),
        sa.ForeignKeyConstraint(
            ["updated_by_user_id"], ["users.id"], ondelete="SET NULL"
        ),
        sa.PrimaryKeyConstraint("id"),
    )
    op.execute(
        "INSERT INTO ai_history_settings (id, retention_days, updated_at) "
        "VALUES (1, 30, timezone('utc', now()))"
    )


def downgrade() -> None:
    op.drop_table("ai_history_settings")
    op.drop_index("ix_ai_requests_diagram_id", table_name="ai_requests")
    op.drop_index("ix_ai_requests_created", table_name="ai_requests")
    op.drop_index("ix_ai_requests_user_created", table_name="ai_requests")
    op.drop_table("ai_requests")
