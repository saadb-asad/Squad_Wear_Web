import os
from dotenv import load_dotenv

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
load_dotenv(os.path.join(BASE_DIR, ".env"), override=True)
load_dotenv(override=True)

from fastapi import FastAPI, WebSocket, WebSocketDisconnect, Depends, Request
from jose import JWTError, jwt
from fastapi.middleware.cors import CORSMiddleware
from typing import List, Dict, Any
import asyncio
import random
import secrets
import string
import uuid
from collections import defaultdict
from datetime import datetime, timedelta
from decimal import Decimal
import resend

resend.api_key = os.getenv("RESEND_API_KEY")
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.future import select
from sqlalchemy.orm import selectinload

from backend.database import get_db, limiter
from backend.models import Order, OrderItem, User, Product
from slowapi import _rate_limit_exceeded_handler
from slowapi.errors import RateLimitExceeded
from fastapi import Response, Form, HTTPException, status, Depends
from fastapi.security import OAuth2PasswordRequestForm

from backend.auth import (
    UserCreate, Token, UserResponse, OTPVerify,
    verify_password, get_password_hash, create_access_token, get_current_user,
    get_current_internal_admin, SECRET_KEY, ALGORITHM
)

from backend.payfast_utils import generate_signature, validate_itn, PAYFAST_MERCHANT_ID, PAYFAST_MERCHANT_KEY, PAYFAST_URL

app = FastAPI(title="SquadWear API")

from pydantic import BaseModel

# Rate Limiting Setup
app.state.limiter = limiter
app.add_exception_handler(RateLimitExceeded, _rate_limit_exceeded_handler)

# Allow CORS for the frontend
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=False,
    allow_methods=["*"],
    allow_headers=["*"],
)

# --- WebSocket Manager ---
class ConnectionManager:
    def __init__(self):
        self.active_connections: List[WebSocket] = []

    async def connect(self, websocket: WebSocket):
        await websocket.accept()
        self.active_connections.append(websocket)

    def disconnect(self, websocket: WebSocket):
        self.active_connections.remove(websocket)

    async def broadcast(self, message: Dict[str, Any]):
        for connection in self.active_connections:
            try:
                await connection.send_json(message)
            except:
                pass

manager = ConnectionManager()

import backend.database as database
from backend.database import Base, use_sqlite_fallback

SEED_PRODUCTS = []

from sqlalchemy import text

@app.on_event("startup")
async def startup_event():
    try:
        async with database.engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
            await conn.execute(text("ALTER TABLE products ADD COLUMN IF NOT EXISTS is_published BOOLEAN NOT NULL DEFAULT TRUE"))
    except Exception as e:
        print(f"Warning: Primary database connection failed ({e}), switching to SQLite fallback...")
        use_sqlite_fallback()
        async with database.engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
            try:
                await conn.execute(text("ALTER TABLE products ADD COLUMN is_published BOOLEAN NOT NULL DEFAULT TRUE"))
            except Exception:
                pass

    async with database.AsyncSessionLocal() as session:
        admin_password = os.getenv("ADMIN_PASSWORD")
        result = await session.execute(select(User).where(User.email == "admin@squadattire.com"))
        admin = result.scalar_one_or_none()
        if admin_password:
            if not admin:
                session.add(User(
                    email="admin@squadattire.com",
                    password_hash=get_password_hash(admin_password),
                    account_type="internal_admin",
                    first_name="Admin",
                    company_name="Squad Attire"
                ))
                await session.commit()
            elif not verify_password(admin_password, admin.password_hash):
                admin.password_hash = get_password_hash(admin_password)
                await session.commit()
        elif admin and verify_password("admin123", admin.password_hash):
            # The old default password is public. Lock the account until ADMIN_PASSWORD is set.
            admin.password_hash = get_password_hash(secrets.token_urlsafe(32))
            await session.commit()
            print("WARNING: admin@squadattire.com used the default password. It is now locked; set ADMIN_PASSWORD to restore access.")

        existing_products = (await session.execute(select(Product))).scalars().all()
        if not existing_products:
            for p in SEED_PRODUCTS:
                session.add(Product(**p))
            await session.commit()
        else:
            seed_map = {p["id"]: p for p in SEED_PRODUCTS}
            for prod in existing_products:
                if prod.id in seed_map:
                    s_item = seed_map[prod.id]
                    prod.category = s_item["category"]
                    prod.name = s_item["name"]
                    prod.subtitle = s_item["subtitle"]
                    prod.description = s_item["description"]
                    prod.price = s_item["price"]
            await session.commit()

# --- Endpoints ---

@app.get("/api/products")
@limiter.limit("60/minute")
async def get_products(request: Request, db: AsyncSession = Depends(get_db)):
    result = await db.execute(select(Product).where(Product.is_published == True).order_by(Product.display_order, Product.name))
    products = result.scalars().all()
    return [
        {
            "id": p.id,
            "name": p.name,
            "subtitle": p.subtitle,
            "price": float(p.price),
            "originalPrice": float(p.original_price) if p.original_price is not None else None,
            "image": p.image,
            "hoverImage": p.hover_image,
            "badge": p.badge,
            "soldOut": p.inventory_count <= 0,
            "description": p.description,
            "sizes": p.sizes,
            "colors": p.colors,
            "category": p.category,
            "isPublished": p.is_published,
        }
        for p in products
    ]

@app.get("/api/products/preview")
@limiter.limit("60/minute")
async def get_products_preview(request: Request, db: AsyncSession = Depends(get_db), admin_user: User = Depends(get_current_internal_admin)):
    result = await db.execute(select(Product).order_by(Product.display_order, Product.name))
    products = result.scalars().all()
    return [
        {
            "id": p.id,
            "name": p.name,
            "subtitle": p.subtitle,
            "price": float(p.price),
            "originalPrice": float(p.original_price) if p.original_price is not None else None,
            "image": p.image,
            "hoverImage": p.hover_image,
            "badge": p.badge,
            "soldOut": p.inventory_count <= 0,
            "description": p.description,
            "sizes": p.sizes,
            "colors": p.colors,
            "category": p.category,
            "isPublished": p.is_published,
        }
        for p in products
    ]

@app.get("/api/admin/products")
async def get_all_admin_products(
    db: AsyncSession = Depends(get_db),
    admin_user: User = Depends(get_current_internal_admin)
):
    result = await db.execute(select(Product).order_by(Product.display_order, Product.name))
    products = result.scalars().all()
    return [
        {
            "id": p.id,
            "name": p.name,
            "subtitle": p.subtitle,
            "price": float(p.price),
            "originalPrice": float(p.original_price) if p.original_price is not None else None,
            "image": p.image,
            "hoverImage": p.hover_image,
            "badge": p.badge,
            "soldOut": p.inventory_count <= 0,
            "description": p.description,
            "sizes": p.sizes,
            "colors": p.colors,
            "category": p.category,
            "isPublished": p.is_published,
        }
        for p in products
    ]

@app.post("/api/admin/products/upload")
async def upload_draft_products(
    products_data: List[Dict[str, Any]],
    publish_immediately: bool = False,
    db: AsyncSession = Depends(get_db),
    admin_user: User = Depends(get_current_internal_admin)
):
    created_count = 0
    updated_count = 0
    for p_item in products_data:
        prod_id = p_item.get("id") or str(uuid.uuid4())
        sku = p_item.get("sku") or f"SQD-{prod_id.upper()[:8]}"
        
        result = await db.execute(select(Product).where((Product.id == prod_id) | (Product.sku == sku)))
        existing = result.scalar_one_or_none()
        
        if existing:
            existing.name = p_item.get("name", existing.name)
            existing.subtitle = p_item.get("subtitle", existing.subtitle)
            existing.price = p_item.get("price", existing.price)
            existing.original_price = p_item.get("originalPrice", p_item.get("original_price", existing.original_price))
            existing.image = p_item.get("image", existing.image)
            existing.hover_image = p_item.get("hoverImage", p_item.get("hover_image", existing.hover_image))
            existing.badge = p_item.get("badge", existing.badge)
            existing.description = p_item.get("description", existing.description)
            existing.sizes = p_item.get("sizes", existing.sizes)
            existing.colors = p_item.get("colors", existing.colors)
            existing.category = p_item.get("category", existing.category)
            existing.inventory_count = p_item.get("inventoryCount", p_item.get("inventory_count", existing.inventory_count))
            existing.is_published = publish_immediately
            updated_count += 1
        else:
            new_prod = Product(
                id=prod_id,
                sku=sku,
                name=p_item["name"],
                subtitle=p_item.get("subtitle"),
                price=p_item["price"],
                original_price=p_item.get("originalPrice", p_item.get("original_price")),
                image=p_item["image"],
                hover_image=p_item.get("hoverImage", p_item.get("hover_image")),
                badge=p_item.get("badge"),
                description=p_item.get("description", ""),
                sizes=p_item.get("sizes", []),
                colors=p_item.get("colors", []),
                category=p_item.get("category", "General"),
                inventory_count=p_item.get("inventoryCount", p_item.get("inventory_count", 10)),
                is_published=publish_immediately
            )
            db.add(new_prod)
            created_count += 1
            
    await db.commit()
    return {
        "status": "success",
        "created": created_count,
        "updated": updated_count,
        "is_published": publish_immediately,
        "message": f"Successfully uploaded {created_count + updated_count} products as {'LIVE' if publish_immediately else 'DRAFT'}"
    }

@app.post("/api/admin/publish-catalog")
async def publish_catalog(
    db: AsyncSession = Depends(get_db),
    admin_user: User = Depends(get_current_internal_admin)
):
    result = await db.execute(select(Product).where(Product.is_published == False))
    draft_products = result.scalars().all()
    count = len(draft_products)
    for p in draft_products:
        p.is_published = True
    await db.commit()
    return {
        "status": "success",
        "published_count": count,
        "message": f"Catalog published! {count} draft products are now live on the website."
    }

# --- Admin Sales Summary Endpoints ---
async def _sales_by_period(db: AsyncSession, since: datetime, key):
    """Sum order totals per period. Grouped in Python so it works on Postgres and SQLite."""
    result = await db.execute(select(Order.created_at, Order.total_amount).where(Order.created_at >= since))
    totals: Dict[Any, Decimal] = defaultdict(Decimal)
    for created_at, amount in result.all():
        totals[key(created_at)] += Decimal(amount)
    return sorted(totals.items())

@app.get("/api/admin/sales/weekly")
async def get_weekly_sales(db: AsyncSession = Depends(get_db), admin_user: User = Depends(get_current_internal_admin)):
    """Return total sales per day for the last 7 days."""
    rows = await _sales_by_period(db, datetime.utcnow() - timedelta(days=7), lambda d: d.date())
    return [{"date": day.isoformat(), "total": float(total)} for day, total in rows]

@app.get("/api/admin/sales/monthly")
async def get_monthly_sales(db: AsyncSession = Depends(get_db), admin_user: User = Depends(get_current_internal_admin)):
    """Return total sales per month for the last 12 months."""
    rows = await _sales_by_period(db, datetime.utcnow() - timedelta(days=365), lambda d: d.date().replace(day=1))
    return [{"month": month.isoformat(), "total": float(total)} for month, total in rows]

# --- Updated Order Status Endpoint to support cancellation and broadcast ---
ORDER_STATUSES = {"pending", "paid", "processing", "shipped", "delivered", "cancelled"}

@app.put("/api/orders/{order_id}/status")
@limiter.limit("10/minute")
async def update_order_status(request: Request, order_id: str, status: str, current_user: User = Depends(get_current_internal_admin), db: AsyncSession = Depends(get_db)):
    if status not in ORDER_STATUSES:
        raise HTTPException(status_code=400, detail=f"Invalid status. Use one of: {', '.join(sorted(ORDER_STATUSES))}")
    result = await db.execute(select(Order).options(selectinload(Order.user)).where(Order.id == order_id))
    order = result.scalar_one_or_none()
    if not order:
        raise HTTPException(status_code=404, detail="Order not found")
    order.status = status
    customer = order.user.email if order.user else None
    await db.commit()
    # Broadcast updates
    if status == "cancelled":
        await manager.broadcast({
            "type": "ORDER_CANCELLED",
            "order_id": order_id,
            "customer": customer,
            "timestamp": datetime.utcnow().isoformat()
        })
    else:
        await manager.broadcast({
            "type": "ORDER_UPDATED",
            "order_id": order_id,
            "status": status,
            "timestamp": datetime.utcnow().isoformat()
        })
    return {"id": order.id, "status": status}

@app.post("/api/auth/register", response_model=UserResponse)
async def register(user: UserCreate, db: AsyncSession = Depends(get_db)):
    result = await db.execute(select(User).where(User.email == user.email))
    if result.scalar_one_or_none():
        raise HTTPException(status_code=400, detail="Email already registered")
        
    hashed_password = get_password_hash(user.password)
    db_user = User(
        email=user.email,
        password_hash=hashed_password,
        account_type="customer", # default type
        first_name=user.first_name,
        company_name=user.company_name
    )
    db.add(db_user)
    await db.commit()
    await db.refresh(db_user)
    return db_user

@app.post("/api/auth/login")
@limiter.limit("10/minute")
async def login(request: Request, form_data: OAuth2PasswordRequestForm = Depends(), db: AsyncSession = Depends(get_db)):
    result = await db.execute(select(User).where(User.email == form_data.username))
    user = result.scalar_one_or_none()
    if not user or not verify_password(form_data.password, user.password_hash):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Incorrect email or password",
            headers={"WWW-Authenticate": "Bearer"},
        )
    
    otp = ''.join(random.choices(string.digits, k=6))
    user.otp_code = otp
    user.otp_expires_at = datetime.utcnow() + timedelta(minutes=10)
    await db.commit()
    
    if resend.api_key:
        try:
            await resend.Emails.send_async({
                "from": "SquadWear Support <support@squadattire.com>",
                "to": user.email,
                "subject": "Your SquadWear Login OTP",
                "html": f"<p>Your login code is: <strong>{otp}</strong></p><p>This code expires in 10 minutes.</p>"
            })
            print(f"Sent OTP email to {user.email}")
        except Exception as e:
            print(f"Failed to send OTP email: {e}")
            print(f"\n{'='*40}\nOTP FOR {user.email}: {otp}\n{'='*40}\n")
    else:
        print(f"\n{'='*40}\nOTP FOR {user.email}: {otp}\n{'='*40}\n")
    
    return {"require_otp": True, "email": user.email}

MAX_OTP_ATTEMPTS = 5
otp_failures: Dict[str, int] = defaultdict(int)

@app.post("/api/auth/verify-otp", response_model=Token)
@limiter.limit("10/minute")
async def verify_otp(request: Request, otp_data: OTPVerify, db: AsyncSession = Depends(get_db)):
    result = await db.execute(select(User).where(User.email == otp_data.email))
    user = result.scalar_one_or_none()
    
    if not user or not user.otp_code:
        raise HTTPException(status_code=400, detail="Invalid OTP or user")
        
    if not secrets.compare_digest(user.otp_code, otp_data.otp_code):
        otp_failures[user.email] += 1
        if otp_failures[user.email] >= MAX_OTP_ATTEMPTS:
            # Too many wrong guesses: burn the code so the user has to log in again.
            user.otp_code = None
            user.otp_expires_at = None
            otp_failures.pop(user.email, None)
            await db.commit()
        raise HTTPException(status_code=400, detail="Incorrect OTP")
    otp_failures.pop(user.email, None)
        
    if not user.otp_expires_at or datetime.utcnow() > user.otp_expires_at:
        raise HTTPException(status_code=400, detail="OTP has expired")
        
    # Valid OTP
    user.otp_code = None
    user.otp_expires_at = None
    await db.commit()
    
    access_token = create_access_token(data={"sub": user.email})
    return {"access_token": access_token, "token_type": "bearer"}

@app.get("/api/auth/me", response_model=UserResponse)
async def read_users_me(current_user: User = Depends(get_current_user)):
    return current_user

# @app.get("/api/products")  # duplicate removed
# @limiter.limit("60/minute")
# async def get_products(request: Request, db: AsyncSession = Depends(get_db)):


class UserUpdate(BaseModel):
    first_name: str
    company_name: str | None = None

@app.put("/api/auth/me", response_model=UserResponse)
async def update_users_me(user_update: UserUpdate, current_user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    current_user.first_name = user_update.first_name
    current_user.company_name = user_update.company_name
    await db.commit()
    await db.refresh(current_user)
    return current_user

@app.delete("/api/auth/me")
async def delete_users_me(current_user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    # Delete associated orders and order items first to satisfy foreign key constraints
    result = await db.execute(select(Order).where(Order.user_id == current_user.id))
    orders = result.scalars().all()
    for order in orders:
        await db.execute(OrderItem.__table__.delete().where(OrderItem.order_id == order.id))
        await db.execute(Order.__table__.delete().where(Order.id == order.id))
    
    await db.delete(current_user)
    await db.commit()
    return {"message": "User deleted successfully"}

@app.get("/api/orders")
@limiter.limit("20/minute")
async def get_orders(request: Request, current_user: User = Depends(get_current_internal_admin), db: AsyncSession = Depends(get_db)):
    # Fetch orders from database with related users and items
    result = await db.execute(
        select(Order)
        .options(selectinload(Order.user))
        .options(selectinload(Order.items).selectinload(OrderItem.product))
        .order_by(Order.created_at.desc())
    )
    db_orders = result.scalars().all()
    
    # Format to match the frontend expectations
    formatted_orders = []
    for order in db_orders:
        formatted_orders.append({
            "id": order.id,
            "customerName": f"{order.user.first_name} {order.user.company_name or ''}".strip() if order.user else "Unknown",
            "totalAmount": float(order.total_amount),
            "status": order.status,
            "date": order.created_at.isoformat() + "Z",
            "items": [
                {
                    "id": item.id,
                    "productName": item.product.name if item.product else "Unknown Product",
                    "quantity": item.quantity,
                    "price": float(item.price_at_purchase)
                } for item in order.items
            ]
        })
    return formatted_orders

@app.get("/api/orders/me")
@limiter.limit("20/minute")
async def get_my_orders(request: Request, current_user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    result = await db.execute(
        select(Order)
        .where(Order.user_id == current_user.id)
        .options(selectinload(Order.items).selectinload(OrderItem.product))
        .order_by(Order.created_at.desc())
    )
    db_orders = result.scalars().all()
    
    formatted_orders = []
    for order in db_orders:
        formatted_orders.append({
            "id": order.id,
            "totalAmount": float(order.total_amount),
            "status": order.status,
            "date": order.created_at.isoformat() + "Z",
            "items": [
                {
                    "id": item.id,
                    "productName": item.product.name if item.product else "Unknown Product",
                    "quantity": item.quantity,
                    "price": float(item.price_at_purchase)
                } for item in order.items
            ]
        })
    return formatted_orders

@app.websocket("/ws/admin")
async def websocket_endpoint(websocket: WebSocket, token: str = ""):
    email = None
    try:
        email = jwt.decode(token, SECRET_KEY, algorithms=[ALGORITHM]).get("sub")
    except JWTError:
        pass
    user = None
    if email:
        async with database.AsyncSessionLocal() as session:
            user = (await session.execute(select(User).where(User.email == email))).scalar_one_or_none()
    if not user or user.account_type != "internal_admin":
        await websocket.close(code=1008)
        return
    await manager.connect(websocket)
    try:
        while True:
            data = await websocket.receive_text()
    except WebSocketDisconnect:
        manager.disconnect(websocket)

class CheckoutItem(BaseModel):
    productId: str
    quantity: int

class CheckoutRequest(BaseModel):
    items: List[CheckoutItem]

@app.post("/api/checkout")
@limiter.limit("5/minute")
async def create_checkout(request: Request, cart: CheckoutRequest | None = None, current_user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    user = current_user
    if cart is None or not cart.items:
        raise HTTPException(status_code=400, detail="Cart is empty")

    # Price everything from the database; never trust amounts from the browser.
    quantities: Dict[str, int] = defaultdict(int)
    for item in cart.items:
        if item.quantity < 1 or item.quantity > 99:
            raise HTTPException(status_code=400, detail="Invalid quantity")
        quantities[item.productId] += item.quantity

    result = await db.execute(select(Product).where(Product.id.in_(quantities), Product.is_published == True))
    products = {p.id: p for p in result.scalars().all()}
    total = Decimal("0")
    lines = []
    for product_id, quantity in quantities.items():
        product = products.get(product_id)
        if not product:
            raise HTTPException(status_code=400, detail=f"Unknown product: {product_id}")
        if quantity > product.inventory_count:
            raise HTTPException(status_code=400, detail=f"Not enough stock for {product.name}")
        total += Decimal(product.price) * quantity
        lines.append((product, quantity))

    order = Order(user_id=user.id, total_amount=total, status="pending")
    db.add(order)
    await db.flush()
    for product, quantity in lines:
        db.add(OrderItem(order_id=order.id, product_id=product.id, quantity=quantity, price_at_purchase=product.price))
    await db.commit()
    await db.refresh(order)

    # Generate Payfast form data
    # Note: notify_url must be publicly accessible (e.g., via ngrok) for Payfast to send the ITN
    payfast_data = {
        "merchant_id": PAYFAST_MERCHANT_ID,
        "merchant_key": PAYFAST_MERCHANT_KEY,
        "return_url": "http://localhost:5173/payment-success",
        "cancel_url": "http://localhost:5173/payment-cancelled",
        "notify_url": "https://tricky-zebras-clap.loca.lt/api/payfast/itn",
        "name_first": user.first_name,
        "email_address": user.email,
        "m_payment_id": order.id,
        "amount": f"{order.total_amount:.2f}",
        "item_name": "SquadWear Order",
    }
    
    signature = generate_signature(payfast_data)
    payfast_data["signature"] = signature
    
    return {"payfast_url": PAYFAST_URL, "payment_data": payfast_data}

@app.post("/api/payfast/itn")
async def payfast_itn(request: Request, db: AsyncSession = Depends(get_db)):
    form_data = await request.form()
    data_dict = dict(form_data)
    
    is_valid = await validate_itn(data_dict)
    if not is_valid:
        return Response(status_code=400, content="Invalid ITN")
        
    order_id = data_dict.get("m_payment_id")
    payment_status = data_dict.get("payment_status")
    
    if order_id and payment_status == "COMPLETE":
        result = await db.execute(select(Order).where(Order.id == order_id))
        order = result.scalar_one_or_none()
        if order:
            order.status = "paid"
            await db.commit()
            
            # Broadcast the change via WebSockets
            await manager.broadcast({
                "type": "ORDER_UPDATED",
                "order_id": order.id,
                "status": "paid",
                "timestamp": datetime.utcnow().isoformat()
            })
            
    return Response(status_code=200, content="OK")
