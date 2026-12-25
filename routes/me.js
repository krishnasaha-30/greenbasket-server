import { Router } from "express";

import { stores, users } from "../db.js";
import { verifyToken } from "../middleware/auth.js";
import {
  isRecord,
  optionalString,
  sendError,
} from "../lib/validation.js";

const router = Router();

export function serializeUser(user) {
  return {
    id: user._id.toString(),
    name: user.name ?? "",
    email: user.email ?? "",
    image: user.image || null,
    role: user.role,
    status: user.status ?? "active",
    phone: user.phone ?? "",
    address: user.address ?? "",
    createdAt: user.createdAt ?? null,
  };
}

/** GET /api/me — profile of the signed-in user, plus store info for managers. */
router.get("/", verifyToken, async (req, res) => {
  try {
    const profile = serializeUser(req.user);

    if (req.user.role === "manager") {
      const store = await stores.findOne({ managerId: req.user._id });
      profile.store = store
        ? {
            _id: store._id.toString(),
            storeName: store.storeName,
            description: store.description ?? "",
            location: store.location ?? "",
            image: store.image || null,
            status: store.status,
          }
        : null;
    }

    return res.json({ user: profile });
  } catch (error) {
    console.error("Failed to load profile:", error);
    return sendError(res, 500, "Unable to load your profile right now.");
  }
});

/** PATCH /api/me/profile — update name, phone and delivery address. */
router.patch("/profile", verifyToken, async (req, res) => {
  if (!isRecord(req.body)) {
    return sendError(res, 400, "Invalid request body.");
  }

  const updates = {};

  if (req.body.name !== undefined) {
    const name = optionalString(req.body.name, 80);
    if (name === null || name.length < 2) {
      return sendError(res, 400, "Name must be between 2 and 80 characters.");
    }
    updates.name = name;
  }

  if (req.body.phone !== undefined) {
    const phone = optionalString(req.body.phone, 20);
    if (phone === null || (phone !== "" && !/^[0-9+\-\s()]{7,20}$/.test(phone))) {
      return sendError(res, 400, "Enter a valid phone number.");
    }
    updates.phone = phone;
  }

  if (req.body.address !== undefined) {
    const address = optionalString(req.body.address, 300);
    if (address === null) {
      return sendError(res, 400, "Address must be 300 characters or fewer.");
    }
    updates.address = address;
  }

  if (Object.keys(updates).length === 0) {
    return sendError(res, 400, "No changes were provided.");
  }

  try {
    await users.updateOne(
      { _id: req.user._id },
      { $set: { ...updates, updatedAt: new Date() } },
    );

    const updated = await users.findOne({ _id: req.user._id });
    return res.json({ message: "Profile updated.", user: serializeUser(updated) });
  } catch (error) {
    console.error("Failed to update profile:", error);
    return sendError(res, 500, "Unable to update your profile right now.");
  }
});

export default router;
