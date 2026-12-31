import {
  cleanString,
  isRecord,
  isSafeImageReference,
  optionalString,
  parseNumber,
  slugify,
  toObjectId,
} from "./validation.js";
import { getDiscountPercent, getEffectivePrice, roundMoney } from "./pricing.js";

export const PRODUCT_STATUSES = ["active", "inactive"];
export const CATEGORY_STATUSES = ["active", "inactive"];
export const STORE_STATUSES = ["pending", "approved", "rejected", "suspended"];

const MAX_PRICE = 1000000;
const MAX_STOCK = 100000;

/**
 * Validates a product create (partial = false) or update (partial = true).
 * Returns normalised values; the caller still verifies that the category
 * exists and that the manager owns the target product.
 */
export function validateProductInput(input, { partial = false } = {}) {
  if (!isRecord(input)) {
    return { error: "Invalid request body." };
  }

  const data = {};

  if (!partial || input.name !== undefined) {
    const name = cleanString(input.name, 120);
    if (!name || name.length < 2) {
      return { error: "Product name must be between 2 and 120 characters." };
    }
    data.name = name;
  }

  if (!partial || input.description !== undefined) {
    if (input.description !== undefined) {
      const description = optionalString(input.description, 2000);
      if (description === null) {
        return { error: "Description must be 2000 characters or fewer." };
      }
      data.description = description;
    } else {
      data.description = "";
    }
  }

  if (!partial || input.price !== undefined) {
    const price = parseNumber(input.price);
    if (!Number.isFinite(price) || price <= 0 || price > MAX_PRICE) {
      return { error: "Price must be greater than 0 and at most 1,000,000." };
    }
    data.price = roundMoney(price);
  }

  if (!partial || input.discountPrice !== undefined) {
    const raw = input.discountPrice;

    if (raw === undefined || raw === null || raw === "" || raw === 0) {
      data.discountPrice = null;
    } else {
      const discountPrice = parseNumber(raw);
      if (!Number.isFinite(discountPrice) || discountPrice <= 0 || discountPrice > MAX_PRICE) {
        return { error: "Discount price must be a positive number." };
      }
      data.discountPrice = roundMoney(discountPrice);
    }
  }

  if (!partial || input.stock !== undefined) {
    const stock = parseNumber(input.stock);
    if (!Number.isInteger(stock) || stock < 0 || stock > MAX_STOCK) {
      return { error: "Stock must be a whole number between 0 and 100,000." };
    }
    data.stock = stock;
  }

  if (!partial || input.unit !== undefined) {
    const unit = cleanString(input.unit, 30);
    if (!unit) {
      return { error: "Unit is required (for example 1 kg or 500 ml)." };
    }
    data.unit = unit;
  }

  if (!partial || input.categoryId !== undefined) {
    const categoryId = toObjectId(input.categoryId);
    if (!categoryId) {
      return { error: "Choose a valid category." };
    }
    data.categoryId = categoryId;
  }

  if (!partial || input.image !== undefined) {
    const image = optionalString(input.image, 600);
    if (image === null || (image !== "" && !isSafeImageReference(image))) {
      return { error: "Image must be an uploaded image URL or a site-relative path." };
    }
    data.image = image;
  }

  if (input.status !== undefined) {
    if (!PRODUCT_STATUSES.includes(input.status)) {
      return { error: "Invalid product status." };
    }
    data.status = input.status;
  } else if (!partial) {
    data.status = "active";
  }

  if (
    data.discountPrice !== null &&
    data.discountPrice !== undefined &&
    data.price !== undefined &&
    data.discountPrice >= data.price
  ) {
    return { error: "Discount price must be lower than the regular price." };
  }

  return { data };
}

/** Adds derived price fields that must always stay in sync with price/discountPrice. */
export function applyDerivedProductFields(data, existing = {}) {
  const merged = {
    price: data.price ?? existing.price,
    discountPrice:
      data.discountPrice !== undefined ? data.discountPrice : existing.discountPrice,
  };

  return {
    ...data,
    effectivePrice: getEffectivePrice(merged),
    discountPercent: getDiscountPercent(merged),
  };
}

export function serializeProductCard(product) {
  if (!product) {
    return null;
  }

  const effectivePrice = getEffectivePrice(product);
  const price = roundMoney(Number(product.price));

  return {
    _id: product._id?.toString?.() ?? product._id,
    name: product.name,
    image: product.image || null,
    unit: product.unit,
    price,
    discountPrice:
      product.discountPrice !== null && product.discountPrice !== undefined
        ? roundMoney(Number(product.discountPrice))
        : null,
    effectivePrice,
    discountPercent: getDiscountPercent(product),
    stock: product.stock ?? 0,
    inStock: (product.stock ?? 0) > 0 && product.status !== "inactive",
    sold: product.sold ?? 0,
    status: product.status,
    category: product.category
      ? {
          _id: product.category._id?.toString?.() ?? product.category._id,
          name: product.category.name,
          slug: product.category.slug,
        }
      : null,
    store: product.store
      ? {
          _id: product.store._id?.toString?.() ?? product.store._id,
          storeName: product.store.storeName,
          location: product.store.location ?? "",
        }
      : null,
    createdAt: product.createdAt,
  };
}

export function serializeProductDetail(product) {
  const card = serializeProductCard(product);

  if (!card) {
    return null;
  }

  return {
    ...card,
    description: product.description ?? "",
    store: product.store
      ? {
          _id: product.store._id?.toString?.() ?? product.store._id,
          storeName: product.store.storeName,
          location: product.store.location ?? "",
          description: product.store.description ?? "",
          image: product.store.image ?? null,
          status: product.store.status,
        }
      : null,
    updatedAt: product.updatedAt,
  };
}

export function validateCategoryInput(input, { partial = false } = {}) {
  if (!isRecord(input)) {
    return { error: "Invalid request body." };
  }

  const data = {};

  if (!partial || input.name !== undefined) {
    const name = cleanString(input.name, 60);
    if (!name || name.length < 2) {
      return { error: "Category name must be between 2 and 60 characters." };
    }
    data.name = name;
    data.slug = slugify(name);
    if (!data.slug) {
      return { error: "Category name must contain letters or numbers." };
    }
  }

  if (!partial || input.description !== undefined) {
    const description = optionalString(input.description, 500);
    if (description === null) {
      return { error: "Description must be 500 characters or fewer." };
    }
    data.description = description;
  }

  if (!partial || input.image !== undefined) {
    const image = optionalString(input.image, 600);
    if (image === null || (image !== "" && !isSafeImageReference(image))) {
      return { error: "Image must be an uploaded image URL or a site-relative path." };
    }
    data.image = image;
  }

  if (input.status !== undefined) {
    if (!CATEGORY_STATUSES.includes(input.status)) {
      return { error: "Invalid category status." };
    }
    data.status = input.status;
  } else if (!partial) {
    data.status = "active";
  }

  return { data };
}

export function validateStoreInput(input, { partial = false } = {}) {
  if (!isRecord(input)) {
    return { error: "Invalid request body." };
  }

  const data = {};

  if (!partial || input.storeName !== undefined) {
    const storeName = cleanString(input.storeName, 80);
    if (!storeName || storeName.length < 2) {
      return { error: "Store name must be between 2 and 80 characters." };
    }
    data.storeName = storeName;
  }

  if (!partial || input.description !== undefined) {
    const description = optionalString(input.description, 1000);
    if (description === null) {
      return { error: "Description must be 1000 characters or fewer." };
    }
    data.description = description;
  }

  if (!partial || input.location !== undefined) {
    const location = cleanString(input.location, 160);
    if (!location) {
      return { error: "Store location is required." };
    }
    data.location = location;
  }

  if (!partial || input.image !== undefined) {
    const image = optionalString(input.image, 600);
    if (image === null || (image !== "" && !isSafeImageReference(image))) {
      return { error: "Image must be an uploaded image URL or a site-relative path." };
    }
    data.image = image;
  }

  return { data };
}
