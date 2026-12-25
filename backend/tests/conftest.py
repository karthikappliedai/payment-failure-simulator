import os
import uuid

import psycopg
import pytest
from psycopg import conninfo, sql


@pytest.fixture(scope="session")
def new_database():
    """Makes empty databases, and drops exactly those afterwards."""
    admin = os.environ.get("DATABASE_URL")
    if not admin:
        pytest.exit("Set DATABASE_URL to a PostgreSQL server you can create databases on", 2)
    made = []

    def make() -> str:
        name = f"test_{uuid.uuid4().hex[:12]}"
        with psycopg.connect(admin, autocommit=True) as db:
            db.execute(sql.SQL("CREATE DATABASE {}").format(sql.Identifier(name)))
        made.append(name)
        return conninfo.make_conninfo(admin, dbname=name)

    yield make
    with psycopg.connect(admin, autocommit=True) as db:
        for name in made:
            db.execute(sql.SQL("DROP DATABASE {} WITH (FORCE)").format(sql.Identifier(name)))
