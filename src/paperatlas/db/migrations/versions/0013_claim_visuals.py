"""Visual explanations per claim (systems infographic + intuition scenes); merges the 0011 and 0012 heads

Revision ID: 0013
Revises: 0011, 0012_claim_needs
Create Date: 2026-12-07 18:30:00
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import JSONB

revision = "0013"
down_revision = ("0011", "0012_claim_needs")
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("claims", sa.Column("visuals", JSONB(), nullable=True), schema="research")
    op.add_column("claims", sa.Column("visuals_at", sa.DateTime(timezone=True), nullable=True), schema="research")


def downgrade() -> None:
    op.drop_column("claims", "visuals_at", schema="research")
    op.drop_column("claims", "visuals", schema="research")
