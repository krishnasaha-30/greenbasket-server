import "dotenv/config";
import { MongoClient } from "mongodb";

const mongoUri = process.env.MONGODB_URI || process.env.MongoDB_URI;

if (!mongoUri) {
  throw new Error("MONGODB_URI is not configured. Add it to greenbasket-server/.env");
}

// A single MongoClient is shared by the whole process. The driver maintains an
// internal connection pool, so every request reuses the same topology instead
// of opening a new connection.
const client = new MongoClient(mongoUri, {
  serverSelectionTimeoutMS: 8000,
});

// Fail fast: the API should not pretend to be healthy when the database is down.
await client.connect();
console.log("Connected to MongoDB");

export const DB_NAME = process.env.DB_NAME || "greenbasket";
export const database = client.db(DB_NAME);

// Better Auth collections (managed by the Next.js app, read by this API).
export const users = database.collection("user");

// GreenBasket collections.
export const stores = database.collection("stores");
export const categories = database.collection("categories");
export const products = database.collection("products");
export const carts = database.collection("carts");
export const orders = database.collection("orders");
export const payments = database.collection("payments");
export const stripeEvents = database.collection("stripeEvents");

// Frequently queried fields are indexed. createIndex is idempotent.
await Promise.all([
  users.createIndex({ role: 1, status: 1 }),
  stores.createIndex({ managerId: 1 }, { unique: true }),
  stores.createIndex({ status: 1 }),
  categories.createIndex({ slug: 1 }, { unique: true }),
  products.createIndex(
    { name: "text", description: "text" },
    { weights: { name: 10, description: 2 }, name: "products_text" },
  ),
  products.createIndex({ status: 1, storeId: 1 }),
  products.createIndex({ status: 1, categoryId: 1, effectivePrice: 1 }),
  products.createIndex({ status: 1, sold: -1 }),
  products.createIndex({ status: 1, createdAt: -1 }),
  carts.createIndex({ userId: 1 }, { unique: true }),
  orders.createIndex({ userId: 1, createdAt: -1 }),
  orders.createIndex({ storeId: 1, createdAt: -1 }),
  orders.createIndex({ orderStatus: 1, createdAt: -1 }),
  orders.createIndex({ orderNumber: 1 }, { unique: true }),
  orders.createIndex({ stripeSessionId: 1 }, { sparse: true }),
  payments.createIndex({ userId: 1, createdAt: -1 }),
  payments.createIndex({ orderId: 1 }),
  payments.createIndex({ status: 1, createdAt: -1 }),
  payments.createIndex(
    { stripeSessionId: 1 },
    { unique: true, partialFilterExpression: { stripeSessionId: { $type: "string" } } },
  ),
  stripeEvents.createIndex({ createdAt: 1 }, { expireAfterSeconds: 90 * 24 * 60 * 60 }),
]);
console.log(`MongoDB ready (database: ${DB_NAME})`);
