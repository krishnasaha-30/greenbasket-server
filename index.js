import express from "express";
import cors from "cors";

import {
  categories,
  orders,
  products,
  stores,
} from "./db.js";
import { handleStripeWebhook } from "./routes/payments.js";
import adminRouter from "./routes/admin.js";
import cartRouter from "./routes/cart.js";
import categoriesRouter from "./routes/categories.js";
import managerRouter from "./routes/manager.js";
import meRouter from "./routes/me.js";
import ordersRouter from "./routes/orders.js";
import paymentsRouter from "./routes/payments.js";
import productsRouter from "./routes/products.js";
import storesRouter from "./routes/stores.js";
import uploadsRouter from "./routes/uploads.js";

// ---------------------------------------------------------------------------
// Startup configuration check (never prints values)
// ---------------------------------------------------------------------------
const requiredEnv = ["MONGODB_URI", "BETTER_AUTH_URL", "CLIENT_URL"];
const optionalIntegrationEnv = [
  "STRIPE_SECRET_KEY",
  "STRIPE_WEBHOOK_SECRET",
  "IMGBB_API_KEY",
];

const missingRequired = requiredEnv.filter((name) => !process.env[name]);
if (missingRequired.length > 0) {
  throw new Error(`Missing required environment variables: ${missingRequired.join(", ")}`);
}

const missingOptional = optionalIntegrationEnv.filter((name) => !process.env[name]);
if (missingOptional.length > 0) {
  console.warn(
    `Integration environment variables not set (related features will return 503): ${missingOptional.join(", ")}`,
  );
}

// ---------------------------------------------------------------------------
// Express app
// ---------------------------------------------------------------------------
const app = express();
const PORT = process.env.PORT || 5000;

const allowedOrigins = new Set(
  [process.env.CLIENT_URL, process.env.CORS_ORIGINS]
    .filter(Boolean)
    .flatMap((value) => value.split(","))
    .map((value) => value.trim().replace(/\/+$/, ""))
    .filter(Boolean),
);

app.use(
  cors({
    origin(origin, callback) {
      // Requests without an Origin header (curl, server-to-server) are allowed.
      if (!origin) {
        return callback(null, true);
      }

      const normalized = origin.replace(/\/+$/, "");
      const isLocalhost =
        process.env.NODE_ENV !== "production" &&
        /^http:\/\/localhost:\d+$/.test(normalized);

      if (allowedOrigins.has(normalized) || isLocalhost) {
        return callback(null, true);
      }

      return callback(new Error("Not allowed by CORS"));
    },
  }),
);

// Stripe webhooks need the raw request body, so this route must be registered
// BEFORE express.json(). The router itself verifies the Stripe signature.
app.post(
  "/api/payments/webhook",
  express.raw({ type: "application/json" }),
  handleStripeWebhook,
);

// Product image uploads are sent as raw image bytes (JPG / PNG / WebP).
app.use(
  "/api/uploads",
  express.raw({ type: ["image/jpeg", "image/png", "image/webp"], limit: "5mb" }),
  uploadsRouter,
);

app.use(express.json({ limit: "1mb" }));

// ---------------------------------------------------------------------------
// Health & public information
// ---------------------------------------------------------------------------
app.get("/", (_req, res) => {
  res.json({
    name: "GreenBasket API",
    status: "running",
    health: "/api/health",
  });
});

app.get("/api/health", (_req, res) => {
  res.json({ status: "ok", service: "greenbasket-api", time: new Date().toISOString() });
});

/** Public, real numbers for the homepage (no dummy data). */
app.get("/api/public/stats", async (_req, res, next) => {
  try {
    const approvedStoreIds = await stores.distinct("_id", { status: "approved" });

    const [productCount, categoryCount, storeCount, deliveredOrders] = await Promise.all([
      products.countDocuments({ status: "active", storeId: { $in: approvedStoreIds } }),
      categories.countDocuments({ status: "active" }),
      stores.countDocuments({ status: "approved" }),
      orders.countDocuments({ orderStatus: "delivered" }),
    ]);

    res.json({
      stats: {
        products: productCount,
        categories: categoryCount,
        stores: storeCount,
        deliveredOrders,
      },
    });
  } catch (error) {
    next(error);
  }
});

// ---------------------------------------------------------------------------
// API routes
// ---------------------------------------------------------------------------
app.use("/api/products", productsRouter);
app.use("/api/categories", categoriesRouter);
app.use("/api/stores", storesRouter);
app.use("/api/cart", cartRouter);
app.use("/api/orders", ordersRouter);
app.use("/api/payments", paymentsRouter);
app.use("/api/manager", managerRouter);
app.use("/api/admin", adminRouter);
app.use("/api/me", meRouter);

// Unknown API routes
app.use("/api", (_req, res) => {
  res.status(404).json({ message: "API endpoint not found." });
});

// ---------------------------------------------------------------------------
// Error handling — never leaks stack traces or credentials to clients
// ---------------------------------------------------------------------------
app.use((error, _req, res, next) => {
  if (res.headersSent) {
    return next(error);
  }

  if (error?.type === "entity.parse.failed") {
    return res.status(400).json({ message: "Invalid JSON body." });
  }

  if (error?.type === "entity.too.large") {
    return res.status(413).json({ message: "Request body is too large." });
  }

  if (error?.message === "Not allowed by CORS") {
    return res.status(403).json({ message: "Origin not allowed." });
  }

  console.error("Unhandled API error:", error);
  return res.status(500).json({ message: "Something went wrong on the server." });
});

app.listen(PORT, () => {
  console.log(`GreenBasket API listening on http://localhost:${PORT}`);
});
