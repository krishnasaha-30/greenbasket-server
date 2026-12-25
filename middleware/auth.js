import { ObjectId } from "mongodb";

import { users } from "../db.js";
import {
  isInvalidAccessTokenError,
  verifyAccessToken,
} from "../lib/access-token.js";

/**
 * Verifies the Better Auth JWT sent as `Authorization: Bearer <token>` and
 * loads the matching user from MongoDB. Every protected route relies on this
 * middleware; roles and ownership are always checked on the server.
 */
export async function verifyToken(req, res, next) {
  const authHeader = req.headers.authorization;

  if (!authHeader || !authHeader.startsWith("Bearer ")) {
    return res.status(401).json({ message: "Unauthorized" });
  }

  const token = authHeader.slice("Bearer ".length).trim();
  if (!token) {
    return res.status(401).json({ message: "Unauthorized" });
  }

  let payload;

  try {
    payload = await verifyAccessToken(token);
  } catch (error) {
    if (isInvalidAccessTokenError(error)) {
      return res.status(401).json({ message: "Unauthorized" });
    }

    console.error("Could not verify access token:", error);
    return res.status(503).json({ message: "Unable to verify access token." });
  }

  if (typeof payload.sub !== "string" || !ObjectId.isValid(payload.sub)) {
    return res.status(401).json({ message: "Unauthorized" });
  }

  let user;

  try {
    user = await users.findOne({ _id: new ObjectId(payload.sub) });
  } catch (error) {
    console.error("Could not load access-token user:", error);
    return res.status(500).json({ message: "Unable to authenticate user." });
  }

  if (!user) {
    return res.status(401).json({ message: "Unauthorized" });
  }

  if (user.status === "blocked") {
    return res
      .status(403)
      .json({ message: "Your account has been blocked. Please contact support." });
  }

  req.user = user;
  next();
}

/** Must be used after verifyToken. Accepts one or more allowed roles. */
export function requireRole(...roles) {
  return (req, res, next) => {
    if (!req.user || !roles.includes(req.user.role)) {
      return res.status(403).json({ message: "Forbidden" });
    }
    next();
  };
}

export const requireCustomer = requireRole("customer");
export const requireManager = requireRole("manager");
export const requireAdmin = requireRole("admin");
export const requireManagerOrAdmin = requireRole("manager", "admin");
