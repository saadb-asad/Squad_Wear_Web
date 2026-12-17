"""Optional, SELECT-only checks against a Supabase STAGING database.

    SUPABASE_STAGING_URL=postgresql://... python -m pytest backend/tests/test_supabase_readonly.py
"""
import asyncio
import os

import pytest

URL = os.environ.get("SUPABASE_STAGING_URL")
pytestmark = pytest.mark.skipif(not URL, reason="SUPABASE_STAGING_URL not set")
TABLES = {"users", "products", "orders", "order_items", "order_events", "business_inquiries"}


def fetch(query):
    import asyncpg

    async def run():
        con = await asyncpg.connect(URL, statement_cache_size=0)
        try:
            async with con.transaction(readonly=True):
                return await con.fetch(query)
        finally:
            await con.close()
    return asyncio.run(run())


def test_tables_exist():
    found = {r["tablename"] for r in fetch("SELECT tablename FROM pg_tables WHERE schemaname='public'")}
    assert TABLES <= found


def test_row_level_security_is_on():
    off = [r["tablename"] for r in fetch("SELECT tablename FROM pg_tables WHERE schemaname='public' AND NOT rowsecurity")]
    assert off == []


def test_no_default_admin_password():
    import bcrypt
    rows = fetch("SELECT password_hash FROM users WHERE email='admin@squadattire.com'")
    assert not any(bcrypt.checkpw(b"admin123", r["password_hash"].encode()) for r in rows)
