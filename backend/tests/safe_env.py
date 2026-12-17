"""Import this BEFORE anything from backend.

The app loads backend/.env with override=True, which would point tests at the real
Supabase database. This disables .env loading and forces a local SQLite file.
"""
import os
import tempfile

import dotenv

dotenv.load_dotenv = lambda *a, **k: False

DB_PATH = os.environ.get("SQUAD_TEST_DB") or os.path.join(tempfile.gettempdir(), "squadwear_e2e.db")
os.environ["DATABASE_URL"] = f"sqlite+aiosqlite:///{DB_PATH}"
os.environ["SECRET_KEY"] = "test-only-secret-key"
os.environ.pop("RESEND_API_KEY", None)  # never send real email
os.environ.pop("ALGORITHM", None)

import backend.database as database  # noqa: E402

database.SQLITE_URL = os.environ["DATABASE_URL"]  # the startup fallback must stay here too
assert database.DATABASE_URL.startswith("sqlite"), "refusing to run against a non-SQLite database"
