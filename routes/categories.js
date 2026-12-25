import { Router } from "express";

import { categories, products } from "../db.js";
import { requireAdmin, verifyToken } from "../middleware/auth.js";
import { validateCategoryInput } from "../lib/catalog.js";
import { sendError, toObjectId } from "../lib/validation.js";

const router = Router();

/** GET /api/categories — active categories with live product counts. */
router.get("/", async (_req, res) => {
  try {
    const items = await categories
      .aggregate([
        { $match: { status: "active" } },
        { $sort: { name: 1 } },
        {
          $lookup: {
            from: "products",
            let: { categoryId: "$_id" },
            pipeline: [
              {
                $match: {
                  $expr: {
                    $and: [
                      { $eq: ["$categoryId", "$$categoryId"] },
                      { $eq: ["$status", "active"] },
                    ],
                  },
                },
              },
              { $count: "value" },
            ],
            as: "counts",
          },
        },
        {
          $addFields: {
            productCount: { $ifNull: [{ $arrayElemAt: ["$counts.value", 0] }, 0] },
          },
        },
        { $project: { counts: 0 } },
      ])
      .toArray();

    return res.json({
      items: items.map((category) => ({
        _id: category._id.toString(),
        name: category.name,
        slug: category.slug,
        description: category.description ?? "",
        image: category.image || null,
        productCount: category.productCount ?? 0,
      })),
    });
  } catch (error) {
    console.error("Failed to list categories:", error);
    return sendError(res, 500, "Unable to load categories right now.");
  }
});

/** POST /api/categories — admin only. */
router.post("/", verifyToken, requireAdmin, async (req, res) => {
  const validation = validateCategoryInput(req.body);

  if (validation.error) {
    return sendError(res, 400, validation.error);
  }

  try {
    const existing = await categories.findOne({ slug: validation.data.slug });

    if (existing) {
      return sendError(res, 409, "A category with this name already exists.");
    }

    const now = new Date();
    const result = await categories.insertOne({
      ...validation.data,
      createdAt: now,
      updatedAt: now,
    });

    return res.status(201).json({
      message: "Category created.",
      categoryId: result.insertedId.toString(),
    });
  } catch (error) {
    if (error?.code === 11000) {
      return sendError(res, 409, "A category with this name already exists.");
    }
    console.error("Failed to create category:", error);
    return sendError(res, 500, "Unable to create this category right now.");
  }
});

/** PATCH /api/categories/:id — admin only. */
router.patch("/:id", verifyToken, requireAdmin, async (req, res) => {
  const categoryId = toObjectId(req.params.id);

  if (!categoryId) {
    return sendError(res, 404, "Category not found.");
  }

  const validation = validateCategoryInput(req.body, { partial: true });

  if (validation.error) {
    return sendError(res, 400, validation.error);
  }

  if (Object.keys(validation.data).length === 0) {
    return sendError(res, 400, "No changes were provided.");
  }

  try {
    const category = await categories.findOne({ _id: categoryId });

    if (!category) {
      return sendError(res, 404, "Category not found.");
    }

    if (validation.data.slug && validation.data.slug !== category.slug) {
      const conflict = await categories.findOne({ slug: validation.data.slug });
      if (conflict) {
        return sendError(res, 409, "A category with this name already exists.");
      }
    }

    await categories.updateOne(
      { _id: categoryId },
      { $set: { ...validation.data, updatedAt: new Date() } },
    );

    return res.json({ message: "Category updated." });
  } catch (error) {
    if (error?.code === 11000) {
      return sendError(res, 409, "A category with this name already exists.");
    }
    console.error("Failed to update category:", error);
    return sendError(res, 500, "Unable to update this category right now.");
  }
});

/** DELETE /api/categories/:id — admin only; blocked while products use it. */
router.delete("/:id", verifyToken, requireAdmin, async (req, res) => {
  const categoryId = toObjectId(req.params.id);

  if (!categoryId) {
    return sendError(res, 404, "Category not found.");
  }

  try {
    const category = await categories.findOne({ _id: categoryId });

    if (!category) {
      return sendError(res, 404, "Category not found.");
    }

    const productCount = await products.countDocuments({ categoryId });

    if (productCount > 0) {
      return sendError(
        res,
        409,
        `This category still has ${productCount} product(s). Move or delete them first.`,
      );
    }

    await categories.deleteOne({ _id: categoryId });

    return res.json({ message: "Category deleted." });
  } catch (error) {
    console.error("Failed to delete category:", error);
    return sendError(res, 500, "Unable to delete this category right now.");
  }
});

export default router;
