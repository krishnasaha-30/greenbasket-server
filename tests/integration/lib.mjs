// Shared helpers for the GreenBasket integration test run.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

export const API = "http://localhost:5000";
export const CLIENT = "http://localhost:3000";
export const SERVER_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
export const REPO_ROOT = path.resolve(SERVER_DIR, "..");

const envText = fs.readFileSync(path.join(SERVER_DIR, ".env"), "utf8");
const env = Object.fromEntries(
  envText
    .split(/\r?\n/)
    .filter((line) => line.includes("=") && !line.trim().startsWith("#"))
    .map((line) => {
      const i = line.indexOf("=");
      return [line.slice(0, i).trim(), line.slice(i + 1).trim().replace(/^["']|["']$/g, "")];
    }),
);

const require = createRequire(path.join(SERVER_DIR, "package.json"));
const { MongoClient, ObjectId } = require("mongodb");

export { ObjectId };

export const mongo = new MongoClient(env.MONGODB_URI, { serverSelectionTimeoutMS: 8000 });
await mongo.connect();
export const db = mongo.db(env.DB_NAME || "greenbasket");

export const RUN = Date.now().toString(36);
export const TEST_PASSWORD = "GbTest@12345";
export const WEBHOOK_SECRET = env.STRIPE_WEBHOOK_SECRET;

// ---------------------------------------------------------------------------
// Result collection
// ---------------------------------------------------------------------------
export const results = { pass: 0, fail: 0, soft: 0, failures: [], softs: [] };

export function section(title) {
  console.log(`\n=== ${title} ===`);
}

export function check(name, cond, detail) {
  if (cond) {
    results.pass += 1;
    return true;
  }
  results.fail += 1;
  const text =
    detail === undefined
      ? ""
      : typeof detail === "string"
        ? detail
        : JSON.stringify(detail).slice(0, 500);
  results.failures.push(`${name}${text ? ` :: ${text}` : ""}`);
  console.log(`  FAIL ${name}${text ? ` :: ${text}` : ""}`);
  return false;
}

export function eq(name, actual, expected) {
  return check(name, Object.is(actual, expected), `expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
}

export function softCheck(name, cond, detail) {
  if (cond) {
    results.pass += 1;
    return true;
  }
  results.soft += 1;
  const text = detail === undefined ? "" : typeof detail === "string" ? detail : JSON.stringify(detail).slice(0, 400);
  results.softs.push(`${name}${text ? ` :: ${text}` : ""}`);
  console.log(`  WARN ${name}${text ? ` :: ${text}` : ""}`);
  return false;
}

// ---------------------------------------------------------------------------
// HTTP helper
// ---------------------------------------------------------------------------
export async function call(method, urlPath, { token, body, raw, headers = {}, base = API } = {}) {
  const h = { accept: "application/json", ...headers };
  if (token) h.authorization = `Bearer ${token}`;
  let payload;
  if (raw !== undefined) {
    payload = raw;
  } else if (body !== undefined) {
    if (!h["content-type"]) h["content-type"] = "application/json";
    payload = JSON.stringify(body);
  }
  let response;
  try {
    response = await fetch(base + urlPath, { method, headers: h, body: payload });
  } catch (error) {
    return { status: 0, data: { message: `network error: ${error.message}` }, headers: new Headers() };
  }
  const text = await response.text();
  let data = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = text;
    }
  }
  return { status: response.status, data, headers: response.headers };
}

export const GET = (p, o) => call("GET", p, o);
export const POST = (p, o) => call("POST", p, o);
export const PATCH = (p, o) => call("PATCH", p, o);
export const DELETE = (p, o) => call("DELETE", p, o);

export function msg(res) {
  return res?.data && typeof res.data === "object" ? res.data.message : res?.data;
}

// ---------------------------------------------------------------------------
// Better Auth helpers (against the Next.js app)
// ---------------------------------------------------------------------------
function cookiesFrom(response) {
  return response.headers
    .getSetCookie()
    .map((cookie) => cookie.split(";")[0])
    .join("; ");
}

async function fetchToken(cookies) {
  const response = await fetch(`${CLIENT}/api/auth/token`, {
    headers: { cookie: cookies, origin: CLIENT },
  });
  const payload = await response.json().catch(() => null);
  return { status: response.status, token: payload?.token ?? null };
}

export async function signUp({ name, email, password, role }) {
  const response = await fetch(`${CLIENT}/api/auth/sign-up/email`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: CLIENT },
    body: JSON.stringify({ name, email, password, role }),
  });
  const cookies = cookiesFrom(response);
  const body = await response.json().catch(() => null);
  const tokenInfo = cookies ? await fetchToken(cookies) : { status: 0, token: null };
  return {
    status: response.status,
    cookies,
    body,
    user: body?.user ?? null,
    token: tokenInfo.token,
    tokenStatus: tokenInfo.status,
  };
}

export async function login(email, password) {
  const response = await fetch(`${CLIENT}/api/auth/sign-in/email`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: CLIENT },
    body: JSON.stringify({ email, password }),
  });
  const cookies = cookiesFrom(response);
  const body = await response.json().catch(() => null);
  const tokenInfo = cookies ? await fetchToken(cookies) : { status: 0, token: null };
  return {
    email,
    status: response.status,
    cookies,
    user: body?.user ?? null,
    userId: body?.user?.id ?? null,
    role: body?.user?.role ?? null,
    token: tokenInfo.token,
    tokenStatus: tokenInfo.status,
  };
}

// ---------------------------------------------------------------------------
// Stripe webhook signing (HMAC SHA-256, same scheme as Stripe-Signature)
// ---------------------------------------------------------------------------
let eventSeq = 0;

export async function sendWebhook(type, session, { eventId, secret = WEBHOOK_SECRET, omitSignature = false } = {}) {
  eventSeq += 1;
  const id = eventId ?? `evt_gbtest_${RUN}_${eventSeq}`;
  const payload = JSON.stringify({
    id,
    object: "event",
    api_version: "2024-06-20",
    created: Math.floor(Date.now() / 1000),
    type,
    data: { object: session },
  });
  const timestamp = Math.floor(Date.now() / 1000);
  const signature = crypto.createHmac("sha256", secret).update(`${timestamp}.${payload}`).digest("hex");
  const headers = { "content-type": "application/json" };
  if (!omitSignature) headers["stripe-signature"] = `t=${timestamp},v1=${signature}`;
  track.eventIds.add(id);
  const res = await call("POST", "/api/payments/webhook", { raw: payload, headers });
  return { eventId: id, ...res };
}

export function webhookSession(order, sessionId, overrides = {}) {
  return {
    id: sessionId,
    object: "checkout.session",
    payment_status: "paid",
    status: "complete",
    payment_intent: `pi_test_gb_${RUN}_${eventSeq + 1}`,
    amount_total: Math.round(Number(order.totalAmount) * 100),
    currency: "bdt",
    client_reference_id: order._id,
    metadata: {
      orderId: order._id,
      userId: order.userId,
      orderNumber: order.orderNumber,
    },
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// Cleanup registry: only records created by this test run are touched
// ---------------------------------------------------------------------------
export const track = {
  orderIds: new Set(),
  userEmails: new Set(),
  storeIds: new Set(),
  productIds: new Set(),
  categoryIds: new Set(),
  eventIds: new Set(),
};

export function trackOrder(order) {
  track.orderIds.add(order._id);
  return order;
}

export async function cleanupTracked(cartSnapshot) {
  const deleted = { orders: 0, payments: 0, products: 0, stores: 0, categories: 0, users: 0, events: 0 };

  for (const id of track.orderIds) {
    const _id = new ObjectId(id);
    const order = await db.collection("orders").findOne({ _id });
    if (order) {
      // A cancelled order already had its stock restored by the API.
      // Any other order still holds its reservation; only paid orders also
      // bumped the sold counter, so only those are reversed here.
      if (order.orderStatus !== "cancelled") {
        for (const item of order.items || []) {
          const inc = { stock: item.quantity };
          if (order.paymentStatus === "paid") inc.sold = -item.quantity;
          await db.collection("products").updateOne({ _id: item.productId }, { $inc: inc });
        }
      }
      deleted.orders += 1;
      await db.collection("orders").deleteOne({ _id });
    }
    deleted.payments += (await db.collection("payments").deleteMany({ orderId: _id })).deletedCount;
  }

  for (const id of track.productIds) {
    deleted.products += (await db.collection("products").deleteOne({ _id: new ObjectId(id) })).deletedCount;
  }
  for (const id of track.storeIds) {
    deleted.stores += (await db.collection("stores").deleteOne({ _id: new ObjectId(id) })).deletedCount;
  }
  for (const id of track.categoryIds) {
    deleted.categories += (await db.collection("categories").deleteOne({ _id: new ObjectId(id) })).deletedCount;
  }

  for (const email of track.userEmails) {
    const user = await db.collection("user").findOne({ email });
    if (!user) continue;
    await db.collection("carts").deleteMany({ userId: user._id });
    await db.collection("session").deleteMany({ userId: user._id });
    await db.collection("account").deleteMany({ userId: user._id });
    deleted.users += (await db.collection("user").deleteOne({ _id: user._id })).deletedCount;
  }

  if (track.eventIds.size > 0) {
    deleted.events = (
      await db.collection("stripeEvents").deleteMany({ _id: { $in: [...track.eventIds] } })
    ).deletedCount;
  }

  if (cartSnapshot !== undefined) {
    const userId = cartSnapshot?.userId;
    if (userId) {
      await db.collection("carts").deleteMany({ userId });
      if (cartSnapshot) {
        const { _id, ...rest } = cartSnapshot;
        await db.collection("carts").insertOne(rest);
      }
    }
  }

  return deleted;
}

// ---------------------------------------------------------------------------
// Small DB helpers for white-box state checks
// ---------------------------------------------------------------------------
export async function productState(id) {
  const doc = await db.collection("products").findOne({ _id: new ObjectId(id) });
  return doc ? { stock: doc.stock, sold: doc.sold ?? 0, active: doc.status === "active" } : null;
}

export async function orderDoc(id) {
  return db.collection("orders").findOne({ _id: new ObjectId(id) });
}
