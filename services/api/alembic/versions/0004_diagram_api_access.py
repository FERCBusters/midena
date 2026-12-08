"""Diagram API access

Revision ID: 0004_diagram_api_access
Revises: 0003_api_tokens
Create Date: 2026-12-08

An API token reads only the diagrams whose owner allowed API access. Every
existing diagram starts without it, so another application reads nothing
until an owner opts in.
"""

from __future__ import annotations

from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = "0004_diagram_api_access"
down_revision: Union[str, None] = "0003_api_tokens"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column(
        "diagrams",
        sa.Column(
            "api_access", sa.Boolean(), nullable=False, server_default=sa.false()
        ),
    )
    # Existing rows took the default; new rows get theirs from the application.
    op.alter_column("diagrams", "api_access", server_default=None)


def downgrade() -> None:
    op.drop_column("diagrams", "api_access")
