import { Router } from "express";

import { carts, categories, products, stores } from "../db.js";
import { requireCustomer, verifyToken } from "../middleware/auth.js";
import { buildCartView } from "../lib/cart.js";
import { MAX_QUANTITY_PER_ITEM } from "../lib/pricing.js";
import {
  validateCartProductId,
  validateQuantity,
} from "../lib/orders.js";
import { sendError } from "../lib/validation.js";

const router = Router();

router.use(verifyToken, requireCustomer);

/** GET /api/cart — the signed-in customer's cart with live prices and totals. */
router.get("/", async (req, res) => {
  try {
    const cart = await buildCartView(req.user._id);
    return res.json(cart);
  } catch (error) {
    console.error("Failed to load cart:", error);
    return sendError(res, 500, "Unable to load your cart right now.");
  }
});

/** POST /api/cart — add a product (or increase its quantity). */
router.post("/", async (req, res) => {
  const idValidation = validateCartProductId(req.body?.productId);

  if (idValidation.error) {
    return sendError(res, 400, idValidation.error);
  }

  const quantityValidation = validateQuantity(req.body?.quantity ?? 1, {
    min: 1,
    max: MAX_QUANTITY_PER_ITEM,
  });

  if (quantityValidation.error) {
    return sendError(res, 400, quantityValidation.error);
  }

  const productId = idValidation.data;
  const quantity = quantityValidation.data;

  try {
    const product = await products.findOne({ _id: productId });

    if (!product) {
      return sendError(res, 404, "Product not found.");
    }

    const store = await stores.findOne({ _id: product.storeId });

    if (!store || store.status !== "approved") {
      return sendError(res, 409, "This product's store is not accepting orders right now.");
    }

    if (product.status !== "active") {
      return sendError(res, 409, "This product is no longer available.");
    }

    const category = await categories.findOne({ _id: product.categoryId });

    if (!category || category.status !== "active") {
      return sendError(res, 409, "This product is no longer available.");
    }

    if (product.stock <= 0) {
      return sendError(res, 409, "This product is out of stock.");
    }

    const cart = await carts.findOne({ userId: req.user._id });
    const items = Array.isArray(cart?.items) ? cart.items : [];
    const now = new Date();

    if (items.length > 0 && cart.storeId && !cart.storeId.equals(product.storeId)) {
      return sendError(
        res,
        409,
        "Your cart has items from another store. Clear your cart before adding products from a different store.",
      );
    }

    const existing = items.find((item) => item.productId.equals(product._id));
    const nextQuantity = (existing?.quantity ?? 0) + quantity;

    if (nextQuantity > product.stock) {
      return sendError(res, 409, `Only ${product.stock} unit(s) of "${product.name}" are left in stock.`);
    }

    if (nextQuantity > MAX_QUANTITY_PER_ITEM) {
      return sendError(res, 400, `You can order at most ${MAX_QUANTITY_PER_ITEM} units of one product.`);
    }

    if (existing) {
      await carts.updateOne(
        { userId: req.user._id, "items.productId": product._id },
        {
          $set: {
            "items.$.quantity": nextQuantity,
            updatedAt: now,
          },
        },
      );
    } else {
      await carts.updateOne(
        { userId: req.user._id },
        {
          $setOnInsert: { userId: req.user._id, createdAt: now },
          $set: { storeId: product.storeId, updatedAt: now },
          $push: {
            items: {
              productId: product._id,
              quantity: nextQuantity,
              addedAt: now,
            },
          },
        },
        { upsert: true },
      );
    }

    const view = await buildCartView(req.user._id);
    return res.status(existing ? 200 : 201).json({
      message: existing ? "Cart updated." : "Added to cart.",
      cart: view,
    });
  } catch (error) {
    if (error?.code === 11000) {
      return sendError(res, 409, "Your cart was updated elsewhere. Please try again.");
    }
    console.error("Failed to add to cart:", error);
    return sendError(res, 500, "Unable to update your cart right now.");
  }
});

/** PATCH /api/cart/:productId — set a new quantity for one cart item. */
router.patch("/:productId", async (req, res) => {
  const idValidation = validateCartProductId(req.params.productId);

  if (idValidation.error) {
    return sendError(res, 400, idValidation.error);
  }

  const quantityValidation = validateQuantity(req.body?.quantity, {
    min: 1,
    max: MAX_QUANTITY_PER_ITEM,
  });

  if (quantityValidation.error) {
    return sendError(res, 400, quantityValidation.error);
  }

  const productId = idValidation.data;
  const quantity = quantityValidation.data;

  try {
    const cart = await carts.findOne({ userId: req.user._id });
    const existing = cart?.items?.find((item) => item.productId.equals(productId));

    if (!existing) {
      return sendError(res, 404, "This item is not in your cart.");
    }

    const product = await products.findOne({ _id: productId });

    if (!product || product.status !== "active") {
      return sendError(res, 409, "This product is no longer available. Remove it from your cart.");
    }

    const category = await categories.findOne({ _id: product.categoryId });

    if (!category || category.status !== "active") {
      return sendError(res, 409, "This product is no longer available. Remove it from your cart.");
    }

    const store = await stores.findOne({ _id: product.storeId });

    if (!store || store.status !== "approved") {
      return sendError(res, 409, "This product's store is not accepting orders right now.");
    }

    if (quantity > product.stock) {
      return sendError(res, 409, `Only ${product.stock} unit(s) of "${product.name}" are left in stock.`);
    }

    await carts.updateOne(
      { userId: req.user._id, "items.productId": productId },
      {
        $set: {
          "items.$.quantity": quantity,
          updatedAt: new Date(),
        },
      },
    );

    const view = await buildCartView(req.user._id);
    return res.json({ message: "Cart updated.", cart: view });
  } catch (error) {
    console.error("Failed to update cart item:", error);
    return sendError(res, 500, "Unable to update your cart right now.");
  }
});

/** DELETE /api/cart/:productId — remove one item from the cart. */
router.delete("/:productId", async (req, res) => {
  const idValidation = validateCartProductId(req.params.productId);

  if (idValidation.error) {
    return sendError(res, 400, idValidation.error);
  }

  try {
    const productId = idValidation.data;
    const cart = await carts.findOne({ userId: req.user._id });

    if (!cart?.items?.some((item) => item.productId.equals(productId))) {
      return sendError(res, 404, "This item is not in your cart.");
    }

    const result = await carts.findOneAndUpdate(
      { userId: req.user._id },
      { $pull: { items: { productId } }, $set: { updatedAt: new Date() } },
      { returnDocument: "after" },
    );

    if (!result || !result.items || result.items.length === 0) {
      await carts.updateOne(
        { userId: req.user._id },
        { $set: { items: [], updatedAt: new Date() }, $unset: { storeId: "" } },
      );
    }

    const view = await buildCartView(req.user._id);
    return res.json({ message: "Item removed from cart.", cart: view });
  } catch (error) {
    console.error("Failed to remove cart item:", error);
    return sendError(res, 500, "Unable to update your cart right now.");
  }
});

/** DELETE /api/cart — empty the whole cart. */
router.delete("/", async (req, res) => {
  try {
    await carts.updateOne(
      { userId: req.user._id },
      {
        $set: { items: [], updatedAt: new Date() },
        $unset: { storeId: "" },
      },
    );

    const view = await buildCartView(req.user._id);
    return res.json({ message: "Cart cleared.", cart: view });
  } catch (error) {
    console.error("Failed to clear cart:", error);
    return sendError(res, 500, "Unable to update your cart right now.");
  }
});

export default router;
