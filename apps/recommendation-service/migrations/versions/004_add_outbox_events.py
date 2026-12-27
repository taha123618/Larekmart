"""Add outbox_events table for transactional outbox relay

Revision ID: 004_add_outbox_events
Revises: 003_add_vector_hnsw_indexes
Create Date: 2026-12-26 00:00:00.000000

"""
from typing import Sequence, Union
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

revision: str = "004_add_outbox_events"
down_revision: Union[str, None] = "003_add_vector_hnsw_indexes"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table(
        "outbox_events",
        sa.Column("id", sa.String(length=64), primary_key=True),
        sa.Column("topic", sa.String(length=255), nullable=False),
        sa.Column("payload", postgresql.JSONB(astext_type=sa.Text()), nullable=False),
        sa.Column("headers", postgresql.JSONB(astext_type=sa.Text()), nullable=True),
        sa.Column("partition_key", sa.String(length=255), nullable=True),
        sa.Column("status", sa.String(length=32), nullable=False, server_default="PENDING"),
        sa.Column("attempts", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("max_attempts", sa.Integer(), nullable=False, server_default="10"),
        sa.Column("locked_by", sa.String(length=128), nullable=True),
        sa.Column("locked_until", sa.DateTime(timezone=True), nullable=True),
        sa.Column("last_error", sa.Text(), nullable=True),
        sa.Column("published_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.func.now(),
        ),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.func.now(),
        ),
    )
    op.create_index(
        "outbox_events_status_created_at_idx",
        "outbox_events",
        ["status", "created_at"],
    )
    op.create_index(
        "outbox_events_status_locked_until_idx",
        "outbox_events",
        ["status", "locked_until"],
    )


def downgrade() -> None:
    op.drop_index("outbox_events_status_locked_until_idx", table_name="outbox_events")
    op.drop_index("outbox_events_status_created_at_idx", table_name="outbox_events")
    op.drop_table("outbox_events")
