"""Add employee_credentials.password_hash and users.token_version.

Revision ID: 0003_employee_password
Revises: 0002_remove_billing
Create Date: 2026-11-30

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


revision: str = "0003_employee_password"
down_revision: Union[str, None] = "0002_remove_billing"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column(
        "employee_credentials",
        sa.Column("password_hash", sa.String(length=255), nullable=True),
    )
    op.add_column(
        "users",
        sa.Column(
            "token_version",
            sa.Integer(),
            server_default="1",
            nullable=False,
        ),
    )


def downgrade() -> None:
    op.drop_column("users", "token_version")
    op.drop_column("employee_credentials", "password_hash")
