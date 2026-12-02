"""
Warehouse / Inventory Management System - Backend
=================================================
Pure Python (standard library only). No pip install needed.

Run:   python server.py            (opens on http://127.0.0.1:8000)
       python server.py 5000       (use another port)

Files
-----
server.py              -> this file (API + static file server)
data/database.json     -> all data (products, stock_in, stock_out)
static/index.html      -> page
static/style.css       -> design
static/app.js          -> frontend logic (calls the /api/... endpoints)
"""

import json
import math
import mimetypes
import os
import re
import sys
import threading
import traceback
from datetime import datetime
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, unquote, urlparse

# ---------------------------------------------------------------------------
# Config & storage
# ---------------------------------------------------------------------------
BASE_DIR = os.path.dirname(os.path.abspath(__file__))
DATA_DIR = os.path.join(BASE_DIR, "data")
DB_FILE = os.path.join(DATA_DIR, "database.json")
STATIC_DIR = os.path.join(BASE_DIR, "static")

HOST = "127.0.0.1"
DEFAULT_PORT = 8000
DEFAULT_LOW_STOCK_LIMIT = 10
PAID, UNPAID = "Paid", "Unpaid"
MAX_BODY = 1024 * 1024  # 1 MB

LOCK = threading.RLock()  # একসাথে দুইটা রিকোয়েস্ট ডাটা নষ্ট করতে পারবে না


class ApiError(Exception):
    def __init__(self, message, status=400):
        super().__init__(message)
        self.message = message
        self.status = status


def empty_db():
    return {"products": [], "stock_in": [], "stock_out": []}


def save_db(db):
    os.makedirs(DATA_DIR, exist_ok=True)
    tmp = DB_FILE + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(db, f, indent=2, ensure_ascii=False)
    os.replace(tmp, DB_FILE)  # আগে temp এ লিখে replace -> ডাটা নষ্ট হয় না


def load_db():
    os.makedirs(DATA_DIR, exist_ok=True)
    if not os.path.exists(DB_FILE):
        save_db(empty_db())
    try:
        with open(DB_FILE, "r", encoding="utf-8") as f:
            db = json.load(f)
        if not isinstance(db, dict):
            raise ValueError("database root must be an object")
    except (json.JSONDecodeError, ValueError):
        backup = DB_FILE + ".broken-" + datetime.now().strftime("%Y%m%d%H%M%S")
        os.replace(DB_FILE, backup)
        print(f"[warn] database.json was corrupted. Backup saved: {backup}")
        db = empty_db()
        save_db(db)
    for key in ("products", "stock_in", "stock_out"):
        db.setdefault(key, [])
    return db


# ---------------------------------------------------------------------------
# Validation helpers
# ---------------------------------------------------------------------------
def today_str():
    return datetime.now().strftime("%Y-%m-%d")


def now_str():
    return datetime.now().strftime("%Y-%m-%d %H:%M:%S")


def clean_text(value, field, required=False, max_len=200):
    if value is None:
        value = ""
    value = str(value).strip()
    if required and not value:
        raise ApiError(f"{field} is required.")
    if len(value) > max_len:
        raise ApiError(f"{field} is too long (max {max_len} characters).")
    return value


def to_number(value, field, integer=False, allow_zero=True):
    if isinstance(value, bool) or value is None or str(value).strip() == "":
        raise ApiError(f"{field} is required.")
    try:
        num = float(value)
    except (TypeError, ValueError):
        raise ApiError(f"{field} must be a valid number.")
    if not math.isfinite(num):
        raise ApiError(f"{field} must be a valid number.")
    if integer:
        if num != int(num):
            raise ApiError(f"{field} must be a whole number.")
        num = int(num)
    if num < 0 or (num == 0 and not allow_zero):
        raise ApiError(f"{field} must be greater than zero." if not allow_zero
                       else f"{field} cannot be negative.")
    if num > 1_000_000_000:
        raise ApiError(f"{field} is too large.")
    return num


def validate_date(value, field="Date", default_today=False):
    value = "" if value is None else str(value).strip()
    if not value:
        return today_str() if default_today else None
    try:
        return datetime.strptime(value, "%Y-%m-%d").strftime("%Y-%m-%d")
    except ValueError:
        raise ApiError(f"{field} must be in YYYY-MM-DD format.")


def clean_sku(value):
    sku = clean_text(value, "Product code (SKU)", required=True, max_len=40).upper()
    if not re.fullmatch(r"[A-Z0-9][A-Z0-9_.\-]*", sku):
        raise ApiError("SKU may contain only letters, numbers, '-', '_' and '.'.")
    return sku


def query_value(query, key):
    return query.get(key, [""])[0].strip()


def get_range(query):
    start = validate_date(query_value(query, "start"), "Start date")
    end = validate_date(query_value(query, "end"), "End date")
    if start and end and start > end:
        raise ApiError("Start date must be on or before the end date.")
    return start, end


def filter_by_date(records, start, end):
    return [r for r in records
            if (not start or r["date"] >= start) and (not end or r["date"] <= end)]


def next_id(records, prefix):
    nums = []
    for r in records:
        try:
            nums.append(int(str(r["id"]).split("-")[1]))
        except (KeyError, IndexError, ValueError):
            pass
    return f"{prefix}-{(max(nums) if nums else 0) + 1:04d}"


def find_product(db, sku):
    sku = str(sku).strip().upper()
    return next((p for p in db["products"] if p["sku"].upper() == sku), None)


def require_body(body):
    if not isinstance(body, dict):
        raise ApiError("Invalid request body.")
    return body


# ---------------------------------------------------------------------------
# Stock calculation
# ---------------------------------------------------------------------------
def get_stock_map(db):
    """Current = total Stock In - total Stock Out (always calculated from records)."""
    stock = {p["sku"]: {"in": 0, "out": 0, "current": 0} for p in db["products"]}
    for t in db["stock_in"]:
        if t["sku"] in stock:
            stock[t["sku"]]["in"] += t["quantity"]
    for t in db["stock_out"]:
        if t["sku"] in stock:
            stock[t["sku"]]["out"] += t["quantity"]
    for s in stock.values():
        s["current"] = s["in"] - s["out"]
    return stock


def stock_rows(db):
    stock = get_stock_map(db)
    rows = []
    for p in sorted(db["products"], key=lambda p: p["name"].lower()):
        s = stock[p["sku"]]
        rows.append({
            **p,
            "total_in": s["in"],
            "total_out": s["out"],
            "current": s["current"],
            "value": round(s["current"] * p["unit_price"], 2),
            "is_low": s["current"] <= p["low_stock_limit"],
        })
    return rows


def paid_unpaid_summary(records):
    paid = [r for r in records if r["status"] == PAID]
    unpaid = [r for r in records if r["status"] == UNPAID]
    paid_amt = round(sum(r["total_amount"] for r in paid), 2)
    unpaid_amt = round(sum(r["total_amount"] for r in unpaid), 2)
    total = round(paid_amt + unpaid_amt, 2)
    return {
        "paid": {"count": len(paid), "amount": paid_amt},
        "unpaid": {"count": len(unpaid), "amount": unpaid_amt},
        "total_count": len(records),
        "total_amount": total,
        "paid_pct": round(paid_amt / total * 100, 1) if total else 0,
    }


def daily_summary(records):
    days = {}
    for r in records:
        d = days.setdefault(r["date"], {"date": r["date"], "transactions": 0,
                                        "quantity": 0, "amount": 0.0,
                                        "paid": 0.0, "unpaid": 0.0})
        d["transactions"] += 1
        d["quantity"] += r["quantity"]
        d["amount"] += r["total_amount"]
        d["paid" if r["status"] == PAID else "unpaid"] += r["total_amount"]
    out = sorted(days.values(), key=lambda d: d["date"], reverse=True)
    for d in out:
        for k in ("amount", "paid", "unpaid"):
            d[k] = round(d[k], 2)
    return out


def newest_first(records):
    return sorted(records, key=lambda r: (r["date"], r["id"]), reverse=True)


# ---------------------------------------------------------------------------
# Actions
# ---------------------------------------------------------------------------
def create_product(db, body):
    body = require_body(body)
    name = clean_text(body.get("name"), "Product name", required=True, max_len=100)
    sku = clean_sku(body.get("sku"))
    if find_product(db, sku):
        raise ApiError(f"SKU '{sku}' already exists.", 409)
    price = to_number(body.get("unit_price"), "Unit price", allow_zero=False)
    limit_raw = body.get("low_stock_limit")
    limit = DEFAULT_LOW_STOCK_LIMIT if str(limit_raw or "").strip() == "" else \
        to_number(limit_raw, "Low stock limit", integer=True)
    product = {
        "sku": sku,
        "name": name,
        "unit_price": price,
        "description": clean_text(body.get("description"), "Description", max_len=500),
        "low_stock_limit": limit,
        "created_at": now_str(),
    }
    db["products"].append(product)
    save_db(db)
    return product


def update_product(db, sku, body):
    body = require_body(body)
    product = find_product(db, sku)
    if not product:
        raise ApiError("Product not found.", 404)
    if "name" in body:
        product["name"] = clean_text(body["name"], "Product name", required=True, max_len=100)
    if "unit_price" in body:
        product["unit_price"] = to_number(body["unit_price"], "Unit price", allow_zero=False)
    if "description" in body:
        product["description"] = clean_text(body["description"], "Description", max_len=500)
    if "low_stock_limit" in body:
        product["low_stock_limit"] = to_number(body["low_stock_limit"], "Low stock limit", integer=True)
    save_db(db)
    return product


def delete_product(db, sku):
    product = find_product(db, sku)
    if not product:
        raise ApiError("Product not found.", 404)
    db["products"].remove(product)  # পুরনো ট্রানজেকশন হিস্টরিতে থেকে যাবে
    save_db(db)
    return {"deleted": product["sku"]}


def create_stock_in(db, body):
    body = require_body(body)
    product = find_product(db, clean_text(body.get("sku"), "Product", required=True))
    if not product:
        raise ApiError("Product does not exist.", 404)
    record = {
        "id": next_id(db["stock_in"], "IN"),
        "sku": product["sku"],
        "product_name": product["name"],
        "quantity": to_number(body.get("quantity"), "Quantity", integer=True, allow_zero=False),
        "date": validate_date(body.get("date"), "Date", default_today=True),
        "supplier": clean_text(body.get("supplier"), "Supplier", max_len=100),
        "notes": clean_text(body.get("notes"), "Notes", max_len=300),
        "recorded_at": now_str(),
    }
    db["stock_in"].append(record)
    save_db(db)
    record["current_stock"] = get_stock_map(db)[product["sku"]]["current"]
    return record


def create_stock_out(db, body):
    body = require_body(body)
    product = find_product(db, clean_text(body.get("sku"), "Product", required=True))
    if not product:
        raise ApiError("Product does not exist.", 404)
    quantity = to_number(body.get("quantity"), "Quantity", integer=True, allow_zero=False)
    available = get_stock_map(db)[product["sku"]]["current"]
    if available <= 0:
        raise ApiError(f"'{product['name']}' is out of stock.", 409)
    if quantity > available:
        raise ApiError(f"Not enough stock. Only {available} available.", 409)
    status = clean_text(body.get("status"), "Payment status", required=True)
    if status not in (PAID, UNPAID):
        raise ApiError("Payment status must be Paid or Unpaid.")
    date = validate_date(body.get("date"), "Date", default_today=True)
    record = {
        "id": next_id(db["stock_out"], "OUT"),
        "sku": product["sku"],
        "product_name": product["name"],
        "quantity": quantity,
        "unit_price": product["unit_price"],
        "total_amount": round(quantity * product["unit_price"], 2),
        "date": date,
        "customer": clean_text(body.get("customer"), "Customer / party name", required=True, max_len=100),
        "status": status,
        "paid_date": date if status == PAID else "",
        "notes": clean_text(body.get("notes"), "Notes", max_len=300),
        "recorded_at": now_str(),
    }
    db["stock_out"].append(record)
    save_db(db)
    record["current_stock"] = available - quantity
    record["is_low"] = record["current_stock"] <= product["low_stock_limit"]
    return record


def mark_paid(db, tid, body):
    body = body if isinstance(body, dict) else {}
    record = next((r for r in db["stock_out"] if r["id"].upper() == tid.upper()), None)
    if not record:
        raise ApiError("Transaction not found.", 404)
    if record["status"] == PAID:
        raise ApiError("This transaction is already marked as Paid.", 409)
    record["status"] = PAID
    record["paid_date"] = validate_date(body.get("paid_date"), "Payment date", default_today=True)
    save_db(db)
    return record


# ---------------------------------------------------------------------------
# Reports
# ---------------------------------------------------------------------------
def report_dashboard(db):
    rows = stock_rows(db)
    low = [r for r in rows if r["is_low"]]
    today = filter_by_date(db["stock_out"], today_str(), today_str())
    return {
        "total_products": len(rows),
        "total_units": sum(r["current"] for r in rows),
        "stock_value": round(sum(r["value"] for r in rows), 2),
        "low_stock_count": len(low),
        "low_stock": low,
        "today": {
            "date": today_str(),
            "transactions": len(today),
            "quantity": sum(r["quantity"] for r in today),
            "amount": round(sum(r["total_amount"] for r in today), 2),
        },
        "paid_unpaid": paid_unpaid_summary(db["stock_out"]),
    }


def report_stock_out(db, query):
    start, end = get_range(query)
    records = filter_by_date(db["stock_out"], start, end)
    return {
        "start": start, "end": end,
        "records": newest_first(records),
        "daily": daily_summary(records),
        "paid_unpaid": paid_unpaid_summary(records),
        "total_quantity": sum(r["quantity"] for r in records),
        "total_amount": round(sum(r["total_amount"] for r in records), 2),
    }


def report_unpaid(db):
    unpaid = [r for r in db["stock_out"] if r["status"] == UNPAID]
    by_customer = {}
    for r in unpaid:
        c = by_customer.setdefault(r["customer"], {"customer": r["customer"], "count": 0, "due": 0.0})
        c["count"] += 1
        c["due"] += r["total_amount"]
    parties = sorted(by_customer.values(), key=lambda c: -c["due"])
    for c in parties:
        c["due"] = round(c["due"], 2)
    return {
        "records": newest_first(unpaid),
        "parties": parties,
        "total_due": round(sum(r["total_amount"] for r in unpaid), 2),
    }


# ---------------------------------------------------------------------------
# Routing
# ---------------------------------------------------------------------------
def route(method, path, query, body):
    parts = [p for p in path.split("/") if p][1:]  # "api" বাদ দিয়ে
    db = load_db()

    if parts == ["products"]:
        if method == "GET":
            return 200, {"products": stock_rows(db)}
        if method == "POST":
            return 201, create_product(db, body)

    elif len(parts) == 2 and parts[0] == "products":
        if method == "PUT":
            return 200, update_product(db, parts[1], body)
        if method == "DELETE":
            return 200, delete_product(db, parts[1])

    elif parts == ["stock-in"]:
        if method == "GET":
            start, end = get_range(query)
            return 200, {"records": newest_first(filter_by_date(db["stock_in"], start, end))}
        if method == "POST":
            return 201, create_stock_in(db, body)

    elif parts == ["stock-out"]:
        if method == "GET":
            start, end = get_range(query)
            records = filter_by_date(db["stock_out"], start, end)
            status = query_value(query, "status")
            if status in (PAID, UNPAID):
                records = [r for r in records if r["status"] == status]
            return 200, {"records": newest_first(records)}
        if method == "POST":
            return 201, create_stock_out(db, body)

    elif len(parts) == 3 and parts[0] == "stock-out" and parts[2] == "pay" and method == "POST":
        return 200, mark_paid(db, parts[1], body)

    elif parts == ["stock"] and method == "GET":
        rows = stock_rows(db)
        return 200, {"rows": rows,
                     "total_units": sum(r["current"] for r in rows),
                     "total_value": round(sum(r["value"] for r in rows), 2)}

    elif parts == ["low-stock"] and method == "GET":
        return 200, {"rows": [r for r in stock_rows(db) if r["is_low"]]}

    elif parts == ["unpaid"] and method == "GET":
        return 200, report_unpaid(db)

    elif parts == ["dashboard"] and method == "GET":
        return 200, report_dashboard(db)

    elif parts == ["reports", "stock-out"] and method == "GET":
        return 200, report_stock_out(db, query)

    raise ApiError("Not found.", 404)


# ---------------------------------------------------------------------------
# HTTP server
# ---------------------------------------------------------------------------
class Handler(BaseHTTPRequestHandler):
    server_version = "WarehouseServer/1.0"

    def do_GET(self):
        self.handle_request("GET")

    def do_POST(self):
        self.handle_request("POST")

    def do_PUT(self):
        self.handle_request("PUT")

    def do_DELETE(self):
        self.handle_request("DELETE")

    def log_message(self, fmt, *args):
        sys.stderr.write("[%s] %s\n" % (datetime.now().strftime("%H:%M:%S"), fmt % args))

    # -- helpers --
    def send_json(self, status, data):
        payload = json.dumps(data, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(payload)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(payload)

    def read_body(self):
        length = int(self.headers.get("Content-Length") or 0)
        if length <= 0:
            return {}
        if length > MAX_BODY:
            raise ApiError("Request body too large.", 413)
        try:
            return json.loads(self.rfile.read(length).decode("utf-8"))
        except (UnicodeDecodeError, json.JSONDecodeError):
            raise ApiError("Request body must be valid JSON.")

    def serve_static(self, path):
        rel = path.lstrip("/") or "index.html"
        if rel.startswith("static/"):
            rel = rel[len("static/"):]
        root = os.path.realpath(STATIC_DIR)
        full = os.path.realpath(os.path.join(root, rel))
        if not full.startswith(root + os.sep) or not os.path.isfile(full):
            self.send_json(404, {"error": "Not found."})
            return
        ctype = mimetypes.guess_type(full)[0] or "application/octet-stream"
        if full.endswith(".js"):
            ctype = "text/javascript"
        if ctype.startswith("text/") or ctype in ("application/json",):
            ctype += "; charset=utf-8"
        with open(full, "rb") as f:
            data = f.read()
        self.send_response(200)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-cache")
        self.end_headers()
        self.wfile.write(data)

    # -- main dispatcher --
    def handle_request(self, method):
        parsed = urlparse(self.path)
        path = unquote(parsed.path)
        try:
            if path.startswith("/api/"):
                body = self.read_body() if method in ("POST", "PUT") else {}
                with LOCK:
                    status, data = route(method, path, parse_qs(parsed.query), body)
                self.send_json(status, data)
            elif method == "GET":
                self.serve_static(path)
            else:
                self.send_json(405, {"error": "Method not allowed."})
        except ApiError as err:
            self.send_json(err.status, {"error": err.message})
        except Exception:
            traceback.print_exc()
            self.send_json(500, {"error": "Internal server error."})


def main():
    port = DEFAULT_PORT
    if len(sys.argv) > 1:
        try:
            port = int(sys.argv[1])
        except ValueError:
            print("Usage: python server.py [port]")
            sys.exit(1)
    with LOCK:
        load_db()  # data/database.json না থাকলে তৈরি হবে
    try:
        server = ThreadingHTTPServer((HOST, port), Handler)
    except OSError as err:
        print(f"Could not start on port {port}: {err}\nTry another port: python server.py 5000")
        sys.exit(1)
    print(f"Warehouse system running at  http://{HOST}:{port}")
    print("Press Ctrl+C to stop.")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nStopped.")
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
