import { carts, categories, products, stores } from "../db.js";
import { calculateTotals, getEffectivePrice, roundMoney } from "./pricing.js";

/**
 * Builds the customer-facing cart from live database data. Prices and stock
 * are always read fresh so the browser can never dictate what an item costs.
 */
export async function buildCartView(userId) {
  const cart = await carts.findOne({ userId });

  if (!cart || !Array.isArray(cart.items) || cart.items.length === 0) {
    return {
      items: [],
      summary: calculateTotals([]),
      store: null,
      updatedAt: cart?.updatedAt ?? null,
    };
  }

  const productIds = cart.items.map((item) => item.productId);
  const productDocs = await products.find({ _id: { $in: productIds } }).toArray();
  const productMap = new Map(productDocs.map((product) => [String(product._id), product]));

  const storeIds = [...new Set(productDocs.map((product) => product.storeId))];
  const categoryIds = [...new Set(productDocs.map((product) => product.categoryId))];
  const [storeDocs, activeCategoryDocs] = await Promise.all([
    stores.find({ _id: { $in: storeIds } }).toArray(),
    categories.find({ _id: { $in: categoryIds }, status: "active" }).toArray(),
  ]);
  const storeMap = new Map(storeDocs.map((store) => [String(store._id), store]));
  const activeCategoryIds = new Set(activeCategoryDocs.map((category) => String(category._id)));

  const items = [];
  const validLines = [];
  let primaryStore = null;

  for (const item of cart.items) {
    const product = productMap.get(String(item.productId));

    if (!product) {
      items.push({
        productId: String(item.productId),
        quantity: item.quantity,
        available: false,
        issue: "This product is no longer available.",
        lineTotal: 0,
        product: null,
      });
      continue;
    }

    const store = storeMap.get(String(product.storeId));
    if (!primaryStore && store) {
      primaryStore = store;
    }

    const quantity = Number(item.quantity);
    let issue = null;

    if (!store || store.status !== "approved") {
      issue = "This store is not currently accepting orders.";
    } else if (product.status !== "active" || !activeCategoryIds.has(String(product.categoryId))) {
      issue = "This product is no longer available.";
    } else if (product.stock <= 0) {
      issue = "Out of stock.";
    } else if (quantity > product.stock) {
      issue = `Only ${product.stock} left in stock.`;
    } else if (!Number.isInteger(quantity) || quantity < 1) {
      issue = "Invalid quantity.";
    }

    const available = issue === null;
    const effectivePrice = getEffectivePrice(product);
    const lineTotal = available ? roundMoney(effectivePrice * quantity) : 0;

    if (available) {
      validLines.push({ price: effectivePrice, quantity });
    }

    items.push({
      productId: String(product._id),
      quantity,
      available,
      issue,
      lineTotal,
      product: {
        _id: String(product._id),
        name: product.name,
        image: product.image || null,
        unit: product.unit,
        price: roundMoney(Number(product.price)),
        discountPrice:
          product.discountPrice === null || product.discountPrice === undefined
            ? null
            : roundMoney(Number(product.discountPrice)),
        effectivePrice,
        stock: product.stock,
        status: product.status,
        storeId: String(product.storeId),
        storeName: store?.storeName ?? "",
      },
    });
  }

  return {
    items,
    summary: calculateTotals(validLines),
    store: primaryStore
      ? {
          _id: String(primaryStore._id),
          storeName: primaryStore.storeName,
          location: primaryStore.location ?? "",
        }
      : null,
    updatedAt: cart.updatedAt ?? null,
  };
}
