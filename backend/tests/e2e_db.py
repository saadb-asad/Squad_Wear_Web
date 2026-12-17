"""Small helper the browser tests use to seed and read the throwaway database."""
import sqlite3
import sys
import uuid

from backend.tests.safe_env import DB_PATH

con = sqlite3.connect(DB_PATH)
cmd, arg = sys.argv[1], sys.argv[2]
if cmd == "otp":
    print(con.execute("SELECT otp_code FROM users WHERE email=?", (arg,)).fetchone()[0])
elif cmd == "status":
    print(con.execute("SELECT status FROM orders WHERE id=?", (arg,)).fetchone()[0])
elif cmd == "order":
    oid = f"e2e-{uuid.uuid4().hex[:8]}"
    uid = con.execute("SELECT id FROM users WHERE email='admin@squadattire.com'").fetchone()[0]
    con.execute("INSERT INTO orders (id,user_id,total_amount,status,created_at) VALUES (?,?,2800,?,datetime('now'))", (oid, uid, arg))
    con.commit()
    print(oid)
