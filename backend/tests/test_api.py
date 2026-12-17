"""FastAPI backend: accounts, permissions, orders and admin.

xfail = confirmed bug. The test states the correct behaviour; strict mode makes it
show up as soon as the bug is fixed, so you can remove the marker.
"""
import pytest
from backend.database import limiter


def bug(reason, strict=True):
    return pytest.mark.xfail(reason=reason, strict=strict)


PRODUCT = {"id": "p1", "sku": "QA-1", "name": "QA Hoodie", "price": 2800, "image": "/x.jpg", "category": "Hoodies"}


def upload(client, admin, publish=True, **over):
    return client.post(f"/api/admin/products/upload?publish_immediately={str(publish).lower()}",
                       json=[{**PRODUCT, **over}], headers=admin)


def test_register_stores_a_hash_not_the_password(client, login, sql):
    login()
    stored = sql("SELECT password_hash, account_type FROM users WHERE email='buyer@example.test'")[0]
    assert stored[0].startswith("$2") and stored[1] == "customer"


def test_duplicate_email_is_rejected(client, login):
    login()
    r = client.post("/api/auth/register", json={"email": "buyer@example.test", "password": "x", "first_name": "A"})
    assert r.status_code == 400


def test_signup_cannot_self_assign_admin(client):
    r = client.post("/api/auth/register", json={"email": "a@example.test", "password": "Test-pass-1",
                                                "first_name": "A", "account_type": "internal_admin"})
    assert r.json()["account_type"] == "customer"


def test_wrong_password(client, login):
    login()
    r = client.post("/api/auth/login", data={"username": "buyer@example.test", "password": "nope"})
    assert r.status_code == 401


def test_otp_works_once(client, login, sql):
    login()
    client.post("/api/auth/login", data={"username": "buyer@example.test", "password": "Test-pass-1"})
    body = {"email": "buyer@example.test", "otp_code": sql("SELECT otp_code FROM users WHERE email=?", "buyer@example.test")[0][0]}
    assert client.post("/api/auth/verify-otp", json=body).status_code == 200
    assert client.post("/api/auth/verify-otp", json=body).status_code == 400


def test_expired_otp(client, login, sql):
    login()
    client.post("/api/auth/login", data={"username": "buyer@example.test", "password": "Test-pass-1"})
    code = sql("SELECT otp_code FROM users WHERE email=?", "buyer@example.test")[0][0]
    sql("UPDATE users SET otp_expires_at='2000-01-01 00:00:00.000000'")
    r = client.post("/api/auth/verify-otp", json={"email": "buyer@example.test", "otp_code": code})
    assert r.status_code == 400


@pytest.mark.parametrize("method,path", [
    ("get", "/api/orders"), ("get", "/api/admin/products"), ("post", "/api/admin/publish-catalog"),
    ("post", "/api/admin/products/upload"), ("put", "/api/orders/x/status?status=paid"),
    ("get", "/api/admin/sales/weekly"), ("get", "/api/admin/sales/monthly"),
])
def test_admin_routes_are_closed(client, login, method, path):
    assert client.request(method, path).status_code == 401
    assert client.request(method, path, headers=login()).status_code == 403


def test_draft_then_publish(client, admin):
    assert upload(client, admin, publish=False).status_code == 200
    assert client.get("/api/products").json() == []
    client.post("/api/admin/publish-catalog", headers=admin)
    assert [p["id"] for p in client.get("/api/products").json()] == ["p1"]


def test_customers_only_see_their_own_orders(client, login, sql):
    a, b = login("a@example.test"), login("b@example.test")
    uid = sql("SELECT id FROM users WHERE email='a@example.test'")[0][0]
    sql("INSERT INTO orders (id,user_id,total_amount,status,created_at) VALUES ('o1',?,100,'pending',datetime('now'))", uid)
    assert [o["id"] for o in client.get("/api/orders/me", headers=a).json()] == ["o1"]
    assert client.get("/api/orders/me", headers=b).json() == []


def test_checkout_is_rate_limited(client, login):
    headers = login()
    limiter.enabled = True
    limiter.reset()
    codes = [client.post("/api/checkout", headers=headers).status_code for _ in range(6)]
    assert codes[-1] == 429


def test_default_admin_password_does_not_work(client):
    r = client.post("/api/auth/login", data={"username": "admin@squadattire.com", "password": "admin123"})
    assert r.status_code == 401


def test_otp_guessing_is_blocked(client, login):
    login()
    client.post("/api/auth/login", data={"username": "buyer@example.test", "password": "Test-pass-1"})
    limiter.enabled = True
    codes = [client.post("/api/auth/verify-otp", json={"email": "buyer@example.test", "otp_code": "abcdef"}).status_code
             for _ in range(30)]
    assert 429 in codes


def test_drafts_are_private(client, admin, login):
    upload(client, admin, publish=False)
    assert client.get("/api/products/preview").status_code == 401
    assert client.get("/api/products/preview", headers=login()).status_code == 403
    assert [p["id"] for p in client.get("/api/products/preview", headers=admin).json()] == ["p1"]


def test_admin_websocket_requires_auth(client, admin, login):
    for query in ("", "?token=garbage", f"?token={login('c@example.test')['Authorization'][7:]}"):
        with pytest.raises(Exception):
            with client.websocket_connect(f"/ws/admin{query}") as ws:
                ws.send_text("hi")
    with client.websocket_connect(f"/ws/admin?token={admin['Authorization'][7:]}") as ws:
        ws.send_text("hi")


def test_invalid_status_is_rejected(client, admin, sql):
    sql("INSERT INTO orders (id,user_id,total_amount,status,created_at) SELECT 'o1',id,100,'pending',datetime('now') FROM users LIMIT 1")
    assert client.put("/api/orders/o1/status?status=banana", headers=admin).status_code >= 400


def test_missing_order_is_404(client, admin):
    assert client.put("/api/orders/nope/status?status=paid", headers=admin).status_code == 404


def test_upload_without_id(client, admin):
    assert upload(client, admin, id=None).status_code == 200


@pytest.mark.parametrize("period", ["weekly", "monthly"])
def test_sales_reports(client, admin, period):
    assert client.get(f"/api/admin/sales/{period}", headers=admin).status_code == 200


def test_payfast_itn_rejects_cleanly(client):
    assert client.post("/api/payfast/itn", data={"m_payment_id": "x"}).status_code == 400


def test_checkout_records_the_cart(client, admin, login, sql):
    upload(client, admin)
    client.post("/api/checkout", json={"items": [{"productId": "p1", "quantity": 2}]}, headers=login())
    assert sql("SELECT total_amount FROM orders")[0][0] == 5600
    assert sql("SELECT quantity FROM order_items") == [(2,)]
