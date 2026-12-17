"""Test server for the admin browser tests."""
from backend.tests import safe_env
import os

os.environ["ADMIN_PASSWORD"] = "e2e-admin-password"

if os.path.exists(safe_env.DB_PATH):
    os.remove(safe_env.DB_PATH)

import uvicorn
from backend.main import app

uvicorn.run(app, host="127.0.0.1", port=8000, log_level="warning")
