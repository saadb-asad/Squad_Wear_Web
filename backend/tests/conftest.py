import os
import tempfile

os.environ["SQUAD_TEST_DB"] = os.path.join(tempfile.mkdtemp(), "pytest.db")
from backend.tests import safe_env  # noqa: E402,F401  (must come first)

import sqlite3  # noqa: E402
import pytest  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402
from backend.main import app  # noqa: E402
from backend.database import Base, limiter  # noqa: E402


@pytest.fixture
def sql():
    def run(query, *args):
        con = sqlite3.connect(safe_env.DB_PATH)
        rows = con.execute(query, args).fetchall()
        con.commit()
        con.close()
        return rows
    return run


@pytest.fixture
def client(sql):
    limiter.enabled = False
    with TestClient(app, raise_server_exceptions=False) as c:
        yield c
    for table in reversed(Base.metadata.sorted_tables):
        sql(f"DELETE FROM {table.name}")


@pytest.fixture
def login(client, sql):
    def do(email="buyer@example.test", password="Test-pass-1"):
        client.post("/api/auth/register", json={"email": email, "password": password, "first_name": "QA"})
        client.post("/api/auth/login", data={"username": email, "password": password})
        code = sql("SELECT otp_code FROM users WHERE email=?", email)[0][0]
        token = client.post("/api/auth/verify-otp", json={"email": email, "otp_code": code}).json()["access_token"]
        return {"Authorization": f"Bearer {token}"}
    return do


@pytest.fixture
def admin(login, sql):
    headers = login("qa-admin@example.test")
    sql("UPDATE users SET account_type='internal_admin' WHERE email='qa-admin@example.test'")
    return headers
