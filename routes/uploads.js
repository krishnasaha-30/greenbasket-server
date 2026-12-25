import { Router } from "express";

import { requireManagerOrAdmin, verifyToken } from "../middleware/auth.js";
import { uploadImageToImgBB, validateImageUpload } from "../lib/uploads.js";
import { sendError } from "../lib/validation.js";

const router = Router();

/**
 * POST /api/uploads/product-image
 * Body: raw image bytes (Content-Type: image/jpeg | image/png | image/webp).
 * Access: store managers and admins.
 */
router.post(
  "/product-image",
  verifyToken,
  requireManagerOrAdmin,
  async (req, res) => {
    const contentType = (req.headers["content-type"] || "").split(";")[0].trim();
    const validation = validateImageUpload(req.body, contentType);

    if (validation.error) {
      return sendError(res, 400, validation.error);
    }

    const result = await uploadImageToImgBB(
      req.body,
      contentType,
      `greenbasket-${Date.now()}`,
    );

    if (result.error) {
      return sendError(res, result.error.status, result.error.message);
    }

    return res.status(201).json({ url: result.url });
  },
);

export default router;
