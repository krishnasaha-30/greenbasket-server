// Sections A-I: public catalogue, auth & roles, profile, cart, orders, payments.
import crypto from "node:crypto";
import {
  CLIENT,
  RUN,
  POST,
  PATCH,
  DELETE,
  GET,
  db,
  ObjectId,
  sendWebhook,
  webhookSession,
  check,
  eq,
  softCheck,
  section,
  track,
  trackOrder,
  productState,
  orderDoc,
  TEST_PASSWORD,
  call,
} from "./lib.mjs";
import {
  ADDRESS,
  P,
  C,
  S,
  resetCart,
  addCart,
  createOrder,
  cartView,
  ensureSession,
  placeOrder,
  findPayment,
} from "./flow.mjs";

const SINGLE_STORE_MSG =
  "Your cart has items from another store. Clear your cart before adding products from a different store.";

// ---------------------------------------------------------------------------
export async function publicCatalogue() {
  section("A. Public catalogue, categories and stores");

  const health = await GET("/api/health");
  eq("health returns 200", health.status, 200);
  eq("health payload ok", health.data?.status, "ok");

  const stats = await GET("/api/public/stats");
  eq("public stats 200", stats.status, 200);
  const pStats = stats.data?.stats ?? {};
  check("stats.products >= 26", pStats.products >= 26, pStats);
  eq("stats.categories >= 8", pStats.categories >= 8, true);
  check("stats.stores >= 2", pStats.stores >= 2, pStats);
  check("stats.deliveredOrders is a number", typeof pStats.deliveredOrders === "number", pStats);

  const cats = await GET("/api/categories");
  eq("categories 200", cats.status, 200);
  check("categories has at least 8 active items", cats.data?.items?.length >= 8, cats.data?.items?.length);
  check(
    "category items expose slug and productCount",
    cats.data.items.every((c) => typeof c.slug === "string" && typeof c.productCount === "number" && c.status === undefined),
    cats.data.items[0],
  );
  const slugs = cats.data.items.map((c) => c.slug);
  for (const s of ["vegetables", "fruits", "dairy-eggs", "rice-grains", "oil-spices", "meat-fish", "snacks-beverages", "bakery-breakfast"]) {
    check(`public category present: ${s}`, slugs.includes(s), slugs);
  }

  const stores = await GET("/api/stores");
  eq("stores 200", stores.status, 200);
  const storeList = stores.data?.items ?? [];
  check("only approved stores are public", storeList.every((s) => s.status === "approved"), storeList.map((s) => s.status));
  check("pending Nusrat store is not public", !storeList.some((s) => s._id === S.nusrat));
  check("Rahim store is public with productCount", storeList.some((s) => s._id === S.rahim && s.productCount >= 16), storeList.find((s) => s._id === S.rahim));
  check("store list does not leak managerId", storeList.every((s) => s.managerId === undefined));

  const rahim = await GET(`/api/stores/${S.rahim}`);
  eq("store detail 200", rahim.status, 200);
  eq("store detail name", rahim.data?.store?.storeName, "Rahim's Fresh Bazar");
  eq("store detail managerName", rahim.data?.store?.managerName, "Rahim Uddin");
  check("store detail productCount >= 16", rahim.data?.store?.productCount >= 16, rahim.data?.store);
  eq("pending store detail is 404", (await GET(`/api/stores/${S.nusrat}`)).status, 404);
  eq("bad store id is 404", (await GET("/api/stores/not-an-id")).status, 404);
  eq("missing store id is 404", (await GET("/api/stores/6c0000000000000000000099")).status, 404);

  const asc = await GET("/api/products?sort=price_asc&limit=60");
  eq("products list 200", asc.status, 200);
  check("products total >= 26", asc.data?.pagination?.total >= 26, asc.data?.pagination);
  const ascItems = asc.data?.items ?? [];
  check(
    "sort=price_asc is ascending by effectivePrice",
    ascItems.every((p, i) => i === 0 || ascItems[i - 1].effectivePrice <= p.effectivePrice),
  );
  eq("pagination page 1 limit 60", asc.data?.pagination?.page, 1);
  eq("sort echoed", asc.data?.sort, "price_asc");

  const desc = await GET("/api/products?sort=price_desc&limit=60");
  const descItems = desc.data?.items ?? [];
  check(
    "sort=price_desc is descending by effectivePrice",
    descItems.every((p, i) => i === 0 || descItems[i - 1].effectivePrice >= p.effectivePrice),
  );

  const popular = await GET("/api/products?sort=popular&limit=20");
  const popItems = popular.data?.items ?? [];
  check(
    "sort=popular is descending by sold",
    popItems.every((p, i) => i === 0 || popItems[i - 1].sold >= p.sold),
  );

  const search = await GET("/api/products?search=rice&limit=20");
  check("search=rice finds at least one product", search.data?.items?.length >= 1, search.data?.items?.length);
  check(
    "search=rice only returns names containing rice",
    search.data.items.every((p) => /rice/i.test(p.name)),
    search.data.items.map((p) => p.name),
  );
  check("search=rice includes Miniket Rice", search.data.items.some((p) => p.name === "Miniket Rice"));

  const regexSearch = await GET("/api/products?search=" + encodeURIComponent(".*(") + "&limit=5");
  eq("regex metacharacters in search do not error", regexSearch.status, 200);

  const byCat = await GET("/api/products?category=vegetables&limit=60");
  check("category filter returns items", byCat.data?.items?.length >= 5, byCat.data?.items?.length);
  check(
    "category filter only returns vegetables",
    byCat.data.items.every((p) => p.category?.slug === "vegetables"),
  );
  const byCatId = await GET(`/api/products?category=${C.fruits}&limit=60`);
  check(
    "category filter also accepts ObjectId",
    byCatId.data?.items?.length >= 1 && byCatId.data.items.every((p) => p.category?.slug === "fruits"),
    byCatId.data?.items?.length,
  );
  const unknownCat = await GET("/api/products?category=does-not-exist");
  eq("unknown category returns 200 empty", unknownCat.status, 200);
  eq("unknown category items empty", unknownCat.data?.items?.length, 0);

  const range = await GET("/api/products?minPrice=100&maxPrice=200&limit=60");
  check("price range returns items", range.data?.items?.length >= 5, range.data?.items?.length);
  check(
    "price range respects effectivePrice bounds",
    range.data.items.every((p) => p.effectivePrice >= 100 && p.effectivePrice <= 200),
  );

  const discounted = await GET("/api/products?discounted=true&sort=discount&limit=60");
  check("discounted filter returns items", discounted.data?.items?.length >= 8, discounted.data?.items?.length);
  check("discounted items all have discountPercent > 0", discounted.data.items.every((p) => p.discountPercent > 0));
  check(
    "sort=discount is descending",
    discounted.data.items.every((p, i) => i === 0 || discounted.data.items[i - 1].discountPercent >= p.discountPercent),
  );

  const inStock = await GET("/api/products?inStock=true&limit=60");
  check("inStock=true only returns stock > 0", inStock.data?.items?.every((p) => p.stock > 0));
  check("out-of-stock syrup is excluded from inStock", !inStock.data.items.some((p) => p._id === P.syrup));

  const page2 = await GET("/api/products?limit=5&page=2&sort=name_asc");
  eq("pagination page 2 returns 5 items", page2.data?.items?.length, 5);
  eq("pagination page echoed", page2.data?.pagination?.page, 2);
  eq("pagination limit echoed", page2.data?.pagination?.limit, 5);
  check("totalPages computed", page2.data?.pagination?.totalPages >= 5, page2.data?.pagination);
  const page1 = await GET("/api/products?limit=5&page=1&sort=name_asc");
  check(
    "page 2 items differ from page 1",
    page2.data.items[0]._id !== page1.data.items[0]._id,
  );

  const capped = await GET("/api/products?limit=500");
  check("limit is capped at 60", capped.data?.pagination?.limit === 60, capped.data?.pagination);

  const detail = await GET(`/api/products/${P.tomato}`);
  eq("product detail 200", detail.status, 200);
  const tp = detail.data?.product ?? {};
  eq("tomato name", tp.name, "Fresh Tomatoes");
  eq("tomato price", tp.price, 80);
  eq("tomato discountPrice", tp.discountPrice, 65);
  eq("tomato effectivePrice", tp.effectivePrice, 65);
  eq("tomato discountPercent", tp.discountPercent, 19);
  eq("tomato store name", tp.store?.storeName, "Rahim's Fresh Bazar");
  eq("tomato category slug", tp.category?.slug, "vegetables");
  check("tomato description present", typeof tp.description === "string" && tp.description.length > 15, tp.description);
  check("tomato has no seller-private fields", tp.store?.managerId === undefined && tp.managerId === undefined);
  eq("invalid product id is 404", (await GET("/api/products/not-an-id")).status, 404);
  const missing = await GET("/api/products/6d0000000000000000000099");
  eq("missing product id is 404", missing.status, 404);
  eq("missing product message", missing.data?.message, "Product not found.");
}

// ---------------------------------------------------------------------------
export async function authAndRoles(ctx) {
  section("B. Authentication, role checks and profile");

  for (const [label, acct, role] of [
    ["customer", ctx.customer, "customer"],
    ["manager1", ctx.manager1, "manager"],
    ["manager2", ctx.manager2, "manager"],
    ["manager3", ctx.manager3, "manager"],
    ["admin", ctx.admin, "admin"],
  ]) {
    eq(`${label} sign-in 200`, acct.status, 200);
    eq(`${label} role`, acct.role, role);
    check(`${label} received JWT`, typeof acct.token === "string" && acct.token.split(".").length === 3, acct.tokenStatus);
    if (acct.token) {
      const claims = JSON.parse(Buffer.from(acct.token.split(".")[1], "base64url").toString());
      eq(`${label} JWT audience`, claims.aud, "greenbasket-api");
      eq(`${label} JWT issuer`, claims.iss, CLIENT);
      eq(`${label} JWT sub matches user`, claims.sub, acct.userId);
      eq(`${label} JWT role claim`, claims.role, role);
    }
  }

  const noToken = await GET("/api/me");
  eq("GET /api/me without token is 401", noToken.status, 401);
  eq("401 message", noToken.data?.message, "Unauthorized");
  eq("GET /api/me with garbage token is 401", (await GET("/api/me", { token: "abc.def.ghi" })).status, 401);
  eq("GET /api/me with tampered token is 401", (await GET("/api/me", { token: ctx.customer.token.slice(0, -3) + "abc" })).status, 401);

  const me = await GET("/api/me", { token: ctx.customer.token });
  eq("customer /api/me 200", me.status, 200);
  eq("customer /api/me role", me.data?.user?.role, "customer");
  eq("customer /api/me email", me.data?.user?.email, "customer@greenbasket.com");
  check("customer /api/me hides password", me.data?.user?.password === undefined);

  const mgrMe = await GET("/api/me", { token: ctx.manager1.token });
  eq("manager /api/me store status", mgrMe.data?.user?.store?.status, "approved");
  eq("manager /api/me store name", mgrMe.data?.user?.store?.storeName, "Rahim's Fresh Bazar");

  // Role matrix
  const matrix = [
    ["customer GET /api/admin/users", ctx.customer.token, "GET", "/api/admin/users", undefined, 403],
    ["customer GET /api/admin/analytics", ctx.customer.token, "GET", "/api/admin/analytics", undefined, 403],
    ["customer GET /api/manager/store", ctx.customer.token, "GET", "/api/manager/store", undefined, 403],
    ["customer GET /api/manager/analytics", ctx.customer.token, "GET", "/api/manager/analytics", undefined, 403],
    ["customer POST /api/products", ctx.customer.token, "POST", "/api/products", { name: "Hack" }, 403],
    ["customer POST /api/stores", ctx.customer.token, "POST", "/api/stores", { storeName: "Hack" }, 403],
    ["customer PATCH /api/categories", ctx.customer.token, "PATCH", `/api/categories/${C.veg}`, { name: "Hack" }, 403],
    ["customer DELETE /api/products", ctx.customer.token, "DELETE", `/api/products/${P.tomato}`, undefined, 403],
    ["customer POST /api/uploads", ctx.customer.token, "POST", "/api/uploads/product-image", undefined, 403],
    ["manager GET /api/admin/users", ctx.manager1.token, "GET", "/api/admin/users", undefined, 403],
    ["manager GET /api/admin/analytics", ctx.manager1.token, "GET", "/api/admin/analytics", undefined, 403],
    ["manager PATCH /api/admin/users", ctx.manager1.token, "PATCH", `/api/admin/users/${ctx.customer.userId}/role`, { role: "admin" }, 403],
    ["manager POST /api/categories", ctx.manager1.token, "POST", "/api/categories", { name: "Hack" }, 403],
    ["admin GET /api/manager/store", ctx.admin.token, "GET", "/api/manager/store", undefined, 403],
    ["admin GET /api/manager/orders", ctx.admin.token, "GET", "/api/manager/orders", undefined, 403],
    ["admin GET /api/cart", ctx.admin.token, "GET", "/api/cart", undefined, 403],
    ["admin POST /api/cart", ctx.admin.token, "POST", "/api/cart", { productId: P.tomato, quantity: 1 }, 403],
    ["admin GET /api/orders", ctx.admin.token, "GET", "/api/orders", undefined, 403],
    ["manager GET /api/cart", ctx.manager1.token, "GET", "/api/cart", undefined, 403],
    ["manager GET /api/orders", ctx.manager1.token, "GET", "/api/orders", undefined, 403],
    ["manager POST /api/orders", ctx.manager1.token, "POST", "/api/orders", { shippingAddress: ADDRESS }, 403],
    ["anonymous GET /api/cart", undefined, "GET", "/api/cart", undefined, 401],
    ["anonymous GET /api/orders", undefined, "GET", "/api/orders", undefined, 401],
    ["anonymous POST /api/orders", undefined, "POST", "/api/orders", { shippingAddress: ADDRESS }, 401],
    ["anonymous POST /api/payments/create-checkout-session", undefined, "POST", "/api/payments/create-checkout-session", { orderId: "x" }, 401],
    ["anonymous POST /api/payments/cancel", undefined, "POST", "/api/payments/cancel", { orderId: "x" }, 401],
    ["anonymous POST /api/products", undefined, "POST", "/api/products", {}, 401],
    ["anonymous GET /api/admin/analytics", undefined, "GET", "/api/admin/analytics", undefined, 401],
    ["anonymous POST /api/uploads", undefined, "POST", "/api/uploads/product-image", undefined, 401],
  ];
  for (const [label, token, method, path, body, expected] of matrix) {
    const res = await call(method, path, { token, body });
    eq(`${label} -> ${expected}`, res.status, expected);
  }

  // Sign-up with role: admin must be coerced to customer.
  const escEmail = `gb.test.escalate.${RUN}@example.com`;
  const esc = await ctx.signUp({ name: "Escalate Tester", email: escEmail, password: TEST_PASSWORD, role: "admin" });
  track.userEmails.add(escEmail);
  eq("sign-up with role=admin succeeds as customer", esc.status, 200);
  eq("sign-up coerces role=admin to customer", esc.user?.role, "customer");
  check("escalation account received JWT", typeof esc.token === "string" && esc.token.length > 20, esc.tokenStatus);
  if (esc.token) {
    const escClaims = JSON.parse(Buffer.from(esc.token.split(".")[1], "base64url").toString());
    eq("escalation JWT role is customer", escClaims.role, "customer");
    const escMe = await GET("/api/me", { token: esc.token });
    eq("escalation /api/me role customer", escMe.data?.user?.role, "customer");
    eq("escalation cannot read admin analytics", (await GET("/api/admin/analytics", { token: esc.token })).status, 403);
  }
  ctx.tempCustomer = { email: escEmail, password: TEST_PASSWORD, token: esc.token, userId: esc.user?.id ?? null, name: "Escalate Tester" };

  // Profile updates
  if (ctx.tempCustomer.token) {
    const tt = ctx.tempCustomer.token;
    const upd = await PATCH("/api/me/profile", {
      token: tt,
      body: { name: "Escalate Tester", phone: "+8801999999999", address: "House 9, Road 2, Dhanmondi, Dhaka" },
    });
    eq("profile update 200", upd.status, 200);
    eq("profile update message", upd.data?.message, "Profile updated.");
    eq("profile update phone persisted", upd.data?.user?.phone, "+8801999999999");
    const badPhone = await PATCH("/api/me/profile", { token: tt, body: { phone: "abc" } });
    eq("profile invalid phone 400", badPhone.status, 400);
    eq("profile invalid phone message", badPhone.data?.message, "Enter a valid phone number.");
    const shortName = await PATCH("/api/me/profile", { token: tt, body: { name: "A" } });
    eq("profile short name 400", shortName.status, 400);
    eq("profile empty body 400", (await PATCH("/api/me/profile", { token: tt, body: {} })).data?.message, "No changes were provided.");
    const longPhone = await PATCH("/api/me/profile", { token: tt, body: { phone: "+88019999999999999999999999" } });
    eq("profile long phone 400", longPhone.status, 400);
    eq("profile endpoint requires auth", (await PATCH("/api/me/profile", { body: { name: "Nope Nope" } })).status, 401);
  }

  // Customer overview before orders exist for this fresh account.
  const overview = await GET("/api/me/overview", { token: ctx.customer.token });
  eq("customer overview 200", overview.status, 200);
  const st = overview.data?.stats ?? {};
  for (const key of ["totalOrders", "pendingOrders", "activeOrders", "completedOrders", "cancelledOrders", "totalSpent", "pendingPayments"]) {
    check(`overview stats.${key} is a number`, typeof st[key] === "number", st);
  }
  check("overview recentOrders is an array", Array.isArray(overview.data?.recentOrders));
  eq("overview requires auth", (await GET("/api/me/overview")).status, 401);

  // Block / reactivate and role changes on temp customer
  const tempId = ctx.tempCustomer.userId;
  const block = await PATCH(`/api/admin/users/${tempId}/status`, { token: ctx.admin.token, body: { status: "blocked" } });
  eq("admin block user 200", block.status, 200);
  eq("admin block message", block.data?.message, "Account blocked.");
  if (ctx.tempCustomer.token) {
    const blocked = await GET("/api/me", { token: ctx.tempCustomer.token });
    eq("blocked user token -> 403", blocked.status, 403);
    eq("blocked user message", blocked.data?.message, "Your account has been blocked. Please contact support.");
  }
  const reactivate = await PATCH(`/api/admin/users/${tempId}/status`, { token: ctx.admin.token, body: { status: "active" } });
  eq("admin reactivate 200", reactivate.status, 200);
  eq("admin reactivate message", reactivate.data?.message, "Account reactivated.");
  if (ctx.tempCustomer.token) {
    eq("reactivated user can use token again", (await GET("/api/me", { token: ctx.tempCustomer.token })).status, 200);
  }
  const promote = await PATCH(`/api/admin/users/${tempId}/role`, { token: ctx.admin.token, body: { role: "manager" } });
  eq("admin promote customer to manager 200", promote.status, 200);
  eq("promote message", promote.data?.message, "Role updated to manager.");
  if (ctx.tempCustomer.token) {
    eq("role change reflected immediately for existing token", (await GET("/api/me", { token: ctx.tempCustomer.token })).data?.user?.role, "manager");
  }
  const demote = await PATCH(`/api/admin/users/${tempId}/role`, { token: ctx.admin.token, body: { role: "customer" } });
  eq("admin demote manager without store 200", demote.status, 200);
  eq("demote message", demote.data?.message, "Role updated to customer.");

  // Admin restrictions
  eq("admin cannot change own role", (await PATCH(`/api/admin/users/${ctx.admin.userId}/role`, { token: ctx.admin.token, body: { role: "customer" } })).data?.message, "You cannot change your own role.");
  eq("admin cannot block self", (await PATCH(`/api/admin/users/${ctx.admin.userId}/status`, { token: ctx.admin.token, body: { status: "blocked" } })).data?.message, "You cannot change your own account status.");
  eq("invalid role rejected", (await PATCH(`/api/admin/users/${tempId}/role`, { token: ctx.admin.token, body: { role: "superuser" } })).data?.message, "Choose a valid role.");
  eq("invalid status rejected", (await PATCH(`/api/admin/users/${tempId}/status`, { token: ctx.admin.token, body: { status: "deleted" } })).data?.message, "Choose a valid account status.");
  eq("same role rejected", (await PATCH(`/api/admin/users/${tempId}/role`, { token: ctx.admin.token, body: { role: "customer" } })).status, 400);
  const ghost = await PATCH(`/api/admin/users/6f0000000000000000000099/role`, { token: ctx.admin.token, body: { role: "customer" } });
  eq("role change for missing user 404", ghost.status, 404);
  const mgrDemote = await PATCH(`/api/admin/users/${ctx.manager1.userId}/role`, { token: ctx.admin.token, body: { role: "customer" } });
  eq("manager owning a store cannot be demoted (409)", mgrDemote.status, 409);
  eq("manager-owns-store message", mgrDemote.data?.message, "This manager still owns a store. Remove their products and store before changing the role.");
  eq("manager1 role unchanged after refused demotion", (await GET("/api/me", { token: ctx.manager1.token })).data?.user?.role, "manager");

  // Sessions are independent per account
  check("different accounts get different tokens", ctx.customer.token !== ctx.manager1.token && ctx.manager1.token !== ctx.admin.token);
}

// ---------------------------------------------------------------------------
export async function cartRules(ctx) {
  section("C. Cart rules, live pricing and delivery charge");
  const T = ctx.customer.token;

  await resetCart(ctx);
  const empty = await cartView(ctx);
  eq("empty cart 200", empty.status, 200);
  eq("empty cart has no items", empty.data?.items?.length, 0);
  eq("empty cart subtotal 0", empty.data?.summary?.subtotal, 0);
  eq("empty cart deliveryCharge 0", empty.data?.summary?.deliveryCharge, 0);
  eq("empty cart total 0", empty.data?.summary?.total, 0);
  eq("empty cart store null", empty.data?.store, null);
  eq("cart requires auth", (await GET("/api/cart")).status, 401);

  // Out of stock product
  const oos = await addCart(ctx, P.syrup, 1);
  eq("adding out-of-stock product -> 409", oos.status, 409);
  eq("out-of-stock message", oos.data?.message, "This product is out of stock.");

  // Stock-capped partial update
  const honey = await addCart(ctx, P.honey, 20);
  eq("add honey x20 -> 201", honey.status, 201);
  eq("add message", honey.data?.message, "Added to cart.");
  eq("cart item quantity 20", honey.data?.cart?.items?.[0]?.quantity, 20);
  const over = await PATCH(`/api/cart/${P.honey}`, { token: T, body: { quantity: 21 } });
  eq("PATCH quantity above stock -> 409", over.status, 409);
  eq("stock cap message", over.data?.message, 'Only 20 unit(s) of "Natural Honey" are left in stock.');
  await DELETE(`/api/cart/${P.honey}`, { token: T });

  // Validation
  eq("add invalid product id 400", (await addCart(ctx, "not-an-id", 1)).data?.message, "Invalid product ID.");
  eq("add unknown product 404", (await addCart(ctx, "6d0000000000000000000099", 1)).status, 404);
  eq("add unknown product message", (await addCart(ctx, "6d0000000000000000000099", 1)).data?.message, "Product not found.");
  eq("add quantity 0 400", (await addCart(ctx, P.tomato, 0)).status, 400);
  eq("add quantity 51 400", (await addCart(ctx, P.tomato, 51)).status, 400);
  eq("add quantity 1.5 400", (await addCart(ctx, P.tomato, 1.5)).status, 400);
  eq("add quantity string 400", (await addCart(ctx, P.tomato, "abc")).status, 400);
  eq("add quantity 51 message", (await addCart(ctx, P.tomato, 51)).data?.message, "Quantity must be a whole number between 1 and 50.");

  // Live pricing + below-threshold delivery
  const tomatoBefore = await productState(P.tomato);
  const add1 = await addCart(ctx, P.tomato, 2);
  eq("add tomato x2 -> 201", add1.status, 201);
  const c1 = add1.data?.cart;
  eq("cart has one line", c1?.items?.length, 1);
  eq("cart item quantity 2", c1?.items?.[0]?.quantity, 2);
  eq("cart item uses effective price 65", c1?.items?.[0]?.product?.effectivePrice, 65);
  eq("cart item lineTotal 130", c1?.items?.[0]?.lineTotal, 130);
  eq("cart summary itemCount 2", c1?.summary?.itemCount, 2);
  eq("cart summary subtotal 130", c1?.summary?.subtotal, 130);
  eq("cart summary deliveryCharge 60 below 1000", c1?.summary?.deliveryCharge, 60);
  eq("cart summary total 190", c1?.summary?.total, 190);
  eq("cart summary currency BDT", c1?.summary?.currency, "BDT");
  eq("cart summary freeDeliveryThreshold 1000", c1?.summary?.freeDeliveryThreshold, 1000);
  eq("cart store is Rahim's", c1?.store?.storeName, "Rahim's Fresh Bazar");
  eq("cart does not change stock", (await productState(P.tomato)).stock, tomatoBefore.stock);

  // Adding same product again bumps quantity
  const add2 = await addCart(ctx, P.tomato, 1);
  eq("adding existing product -> 200", add2.status, 200);
  eq("adding existing message", add2.data?.message, "Cart updated.");
  eq("quantity bumped to 3", add2.data?.cart?.items?.[0]?.quantity, 3);
  eq("subtotal now 195", add2.data?.cart?.summary?.subtotal, 195);

  // Max 50 per item
  const add47 = await addCart(ctx, P.tomato, 47);
  eq("bumping to 50 allowed", add47.status, 200);
  eq("quantity is 50", add47.data?.cart?.items?.[0]?.quantity, 50);
  const add51 = await addCart(ctx, P.tomato, 1);
  eq("beyond 50 rejected 400", add51.status, 400);
  eq("max quantity message", add51.data?.message, "You can order at most 50 units of one product.");
  const set4 = await PATCH(`/api/cart/${P.tomato}`, { token: T, body: { quantity: 4 } });
  eq("PATCH back to 4 -> 200", set4.status, 200);
  eq("subtotal after PATCH 260", set4.data?.cart?.summary?.subtotal, 260);
  eq("PATCH 0 -> 400", (await PATCH(`/api/cart/${P.tomato}`, { token: T, body: { quantity: 0 } })).status, 400);
  eq("PATCH 51 -> 400", (await PATCH(`/api/cart/${P.tomato}`, { token: T, body: { quantity: 51 } })).status, 400);
  eq("PATCH missing item -> 404", (await PATCH(`/api/cart/${P.rice}`, { token: T, body: { quantity: 1 } })).data?.message, "This item is not in your cart.");
  eq("PATCH invalid id -> 400", (await PATCH("/api/cart/not-an-id", { token: T, body: { quantity: 1 } })).data?.message, "Invalid product ID.");

  // Single-store enforcement
  const cross = await addCart(ctx, P.bread, 1);
  eq("adding product from another store -> 409", cross.status, 409);
  eq("single-store message", cross.data?.message, SINGLE_STORE_MSG);
  eq("cart unchanged after rejected cross-store add", (await cartView(ctx)).data?.items?.length, 1);

  // Delivery becomes free at >= 1000
  const addRice = await addCart(ctx, P.rice, 2);
  eq("add rice x2 -> 201", addRice.status, 201);
  const c2 = addRice.data?.cart;
  eq("subtotal 1030 (260 + 770)", c2?.summary?.subtotal, 1030);
  eq("deliveryCharge 0 at >= 1000", c2?.summary?.deliveryCharge, 0);
  eq("total equals subtotal at free delivery", c2?.summary?.total, 1030);
  eq("itemCount 6", c2?.summary?.itemCount, 6);

  // Removing lines
  const removeRice = await DELETE(`/api/cart/${P.rice}`, { token: T });
  eq("remove rice -> 200", removeRice.status, 200);
  eq("remove message", removeRice.data?.message, "Item removed from cart.");
  eq("subtotal back to 260", removeRice.data?.cart?.summary?.subtotal, 260);
  eq("deliveryCharge back to 60", removeRice.data?.cart?.summary?.deliveryCharge, 60);
  eq("remove missing item -> 404", (await DELETE(`/api/cart/${P.rice}`, { token: T })).status, 404);

  // Tampered price fields are ignored (server uses live prices)
  const tampered = await POST("/api/cart", {
    token: T,
    body: { productId: P.tomato, quantity: 1, price: 1, effectivePrice: 1, unitPrice: 1 },
  });
  eq("add with tampered price still 200", tampered.status, 200);
  eq("tampered price ignored: quantity now 5", tampered.data?.cart?.items?.[0]?.quantity, 5);
  eq("tampered price ignored: subtotal 325", tampered.data?.cart?.summary?.subtotal, 325);

  // Clear cart
  const cleared = await DELETE("/api/cart", { token: T });
  eq("clear cart 200", cleared.status, 200);
  eq("clear cart message", cleared.data?.message, "Cart cleared.");
  eq("cleared cart has no items", cleared.data?.cart?.items?.length, 0);
  eq("cleared cart subtotal 0", cleared.data?.cart?.summary?.subtotal, 0);

  // Price changes update the cart view (live pricing)
  const priceBefore = await productState(P.tomato);
  void priceBefore;
  await addCart(ctx, P.tomato, 1);
  await db.collection("products").updateOne({ _id: new ObjectId(P.tomato) }, { $set: { price: 100, discountPrice: 50 } });
  const live = await cartView(ctx);
  eq("live price change reflected: effective 50", live.data?.items?.[0]?.product?.effectivePrice, 50);
  eq("live price change reflected: subtotal 50", live.data?.summary?.subtotal, 50);
  await db.collection("products").updateOne(
    { _id: new ObjectId(P.tomato) },
    { $set: { price: 80, discountPrice: 65, effectivePrice: 65, discountPercent: 19, updatedAt: new Date() } },
  );
  await resetCart(ctx);
  const restored = await cartView(ctx);
  eq("reset cart after live-price test", restored.data?.items?.length, 0);
}

// ---------------------------------------------------------------------------
export async function ordersAndStock(ctx) {
  section("D. Order creation, stock reservation and cancellation");
  const T = ctx.customer.token;

  await resetCart(ctx);
  await addCart(ctx, P.tomato, 2);
  const cartRes = await addCart(ctx, P.rice, 2);
  eq("setup cart subtotal 900", cartRes.data?.cart?.summary?.subtotal, 900);
  eq("setup cart delivery 60 (below threshold)", cartRes.data?.cart?.summary?.deliveryCharge, 60);
  eq("setup cart total 960", cartRes.data?.cart?.summary?.total, 960);

  const tomatoBefore = await productState(P.tomato);
  const riceBefore = await productState(P.rice);
  const soldBefore = { tomato: tomatoBefore.sold, rice: riceBefore.sold };

  // Address validation
  eq("order without address -> 400", (await POST("/api/orders", { token: T, body: {} })).data?.message, "Delivery address is required.");
  const badPhone = await createOrder(ctx, T, { ...ADDRESS, phone: "12" });
  eq("order bad phone -> 400", badPhone.data?.message, "Enter a valid phone number.");
  const badAddr = await createOrder(ctx, T, { ...ADDRESS, address: "abc" });
  eq("order short address -> 400", badAddr.data?.message, "Enter a complete delivery address.");
  const badCity = await createOrder(ctx, T, { ...ADDRESS, city: "" });
  eq("order missing city -> 400", badCity.data?.message, "Enter your city or area.");
  const badName = await createOrder(ctx, T, { ...ADDRESS, name: "A" });
  eq("order short name -> 400", badName.data?.message, "Enter the recipient's full name.");
  eq("invalid order does not touch cart", (await cartView(ctx)).data?.items?.length, 2);

  // Create order (client only sends the address)
  const created = await createOrder(ctx);
  eq("create order 201", created.status, 201);
  eq("create order message", created.data?.message, "Order created. Complete payment to confirm it.");
  const order = created.data?.order;
  if (!order) {
    check("order returned", false, created.data);
    return;
  }
  trackOrder(order);
  check("order number format GB-YYMMDD-XXXXXX", /^GB-\d{6}-[0-9A-F]{6}$/.test(order.orderNumber ?? ""), order.orderNumber);
  eq("order status pending", order.orderStatus, "pending");
  eq("payment status pending", order.paymentStatus, "pending");
  eq("payment method stripe", order.paymentMethod, "stripe");
  eq("order subtotal from server (900)", order.subtotal, 900);
  eq("order deliveryCharge from server (60)", order.deliveryCharge, 60);
  eq("order totalAmount from server (960)", order.totalAmount, 960);
  eq("order has 2 lines", order.items?.length, 2);
  const lineTomato = order.items.find((i) => i.productId === P.tomato);
  const lineRice = order.items.find((i) => i.productId === P.rice);
  eq("tomato line unitPrice 65", lineTomato?.unitPrice, 65);
  eq("tomato lineTotal 130", lineTomato?.lineTotal, 130);
  eq("rice line unitPrice 385", lineRice?.unitPrice, 385);
  eq("rice lineTotal 770", lineRice?.lineTotal, 770);
  eq("order store is Rahim's", order.storeId, S.rahim);
  eq("shipping city saved", order.shippingAddress?.city, "Dhaka");
  eq("shipping notes saved", order.shippingAddress?.notes, "Call before delivery");
  eq("statusHistory starts with pending", order.statusHistory?.[0]?.status, "pending");
  eq("order has no stripe session yet", order.stripeSessionId, undefined);
  ctx.orders = ctx.orders ?? {};
  ctx.orders.cancelled = order;

  // Stock reserved atomically at order creation, sold untouched until paid
  const tomatoAfter = await productState(P.tomato);
  const riceAfter = await productState(P.rice);
  eq("tomato stock reserved (-2)", tomatoAfter.stock, tomatoBefore.stock - 2);
  eq("rice stock reserved (-2)", riceAfter.stock, riceBefore.stock - 2);
  eq("tomato sold unchanged until paid", tomatoAfter.sold, soldBefore.tomato);
  eq("rice sold unchanged until paid", riceAfter.sold, soldBefore.rice);
  eq("cart keeps items while order is pending", (await cartView(ctx)).data?.items?.length, 2);

  // Second identical order from the kept cart reserves again (both stay pending)
  const second = await createOrder(ctx);
  eq("second order from same cart 201", second.status, 201);
  if (second.data?.order) {
    trackOrder(second.data.order);
    eq("second order reserves stock again", (await productState(P.tomato)).stock, tomatoBefore.stock - 4);
    const cancelSecond = await POST("/api/payments/cancel", { token: T, body: { orderId: second.data.order._id } });
    eq("cancelling second order 200", cancelSecond.status, 200);
    eq("stock restored after cancelling second", (await productState(P.tomato)).stock, tomatoBefore.stock - 2);
  }

  // Reading orders
  const own = await GET(`/api/orders/${order._id}`, { token: T });
  eq("owner GET order 200", own.status, 200);
  eq("owner order id", own.data?.order?._id, order._id);
  eq("owner allowedTransitions [cancelled]", JSON.stringify(own.data?.allowedTransitions), JSON.stringify(["cancelled"]));
  check("owner response hides customer block", own.data?.order?.customer === undefined);
  const list = await GET("/api/orders?limit=50", { token: T });
  eq("customer order list 200", list.status, 200);
  check("customer order list contains new order", list.data?.items?.some((o) => o._id === order._id));
  check("customer order list only shows own orders", list.data?.items?.every((o) => o.userId === ctx.customer.userId));
  const listPending = await GET("/api/orders?status=pending&limit=50", { token: T });
  check("status filter works", listPending.data?.items?.every((o) => o.orderStatus === "pending"));
  eq("invalid order status filter 400", (await GET("/api/orders?status=bogus", { token: T })).data?.message, "Invalid order status filter.");

  const byManager1 = await GET(`/api/orders/${order._id}`, { token: ctx.manager1.token });
  eq("owning manager GET order 200", byManager1.status, 200);
  eq("manager sees customer email", byManager1.data?.order?.customer?.email, "customer@greenbasket.com");
  eq("manager allowedTransitions [cancelled]", JSON.stringify(byManager1.data?.allowedTransitions), JSON.stringify(["cancelled"]));
  const byManager2 = await GET(`/api/orders/${order._id}`, { token: ctx.manager2.token });
  eq("other manager GET order 403", byManager2.status, 403);
  const byAdmin = await GET(`/api/orders/${order._id}`, { token: ctx.admin.token });
  eq("admin GET order 200", byAdmin.status, 200);
  eq("admin sees customer block", byAdmin.data?.order?.customer?.email, "customer@greenbasket.com");
  const byOther = await GET(`/api/orders/${order._id}`, { token: ctx.tempCustomer.token });
  eq("other customer GET order 404", byOther.status, 404);
  eq("order bad id 404", (await GET("/api/orders/not-an-id", { token: T })).status, 404);
  eq("order missing id 404", (await GET("/api/orders/6f0000000000000000000099", { token: T })).status, 404);

  // Invalid status transitions while pending
  eq("customer cannot mark order confirmed", (await PATCH(`/api/orders/${order._id}/status`, { token: T, body: { status: "confirmed" } })).data?.message, "You can only cancel an order.");
  const skipAhead = await PATCH(`/api/orders/${order._id}/status`, { token: ctx.manager1.token, body: { status: "processing" } });
  eq("manager cannot skip pending -> processing", skipAhead.status, 409);
  eq("skip message", skipAhead.data?.message, "An order that is pending cannot be moved to processing.");
  eq("other manager cannot change status", (await PATCH(`/api/orders/${order._id}/status`, { token: ctx.manager2.token, body: { status: "cancelled" } })).status, 403);
  eq("invalid status value rejected", (await PATCH(`/api/orders/${order._id}/status`, { token: ctx.manager1.token, body: { status: "bogus" } })).data?.message, "Invalid order status.");
  eq("missing status rejected", (await PATCH(`/api/orders/${order._id}/status`, { token: T, body: {} })).status, 400);

  // Customer cancels pending order
  const cancel = await PATCH(`/api/orders/${order._id}/status`, { token: T, body: { status: "cancelled" } });
  eq("customer cancels pending order 200", cancel.status, 200);
  eq("cancel message", cancel.data?.message, "Order cancelled.");
  eq("order cancelled", cancel.data?.order?.orderStatus, "cancelled");
  eq("payment status cancelled", cancel.data?.order?.paymentStatus, "cancelled");
  eq("cancel statusHistory note", cancel.data?.order?.statusHistory?.at(-1)?.note, "Cancelled by customer");
  eq("cancelled allowedTransitions []", JSON.stringify(cancel.data?.allowedTransitions), "[]");
  eq("tomato stock restored", (await productState(P.tomato)).stock, tomatoBefore.stock);
  eq("rice stock restored", (await productState(P.rice)).stock, riceBefore.stock);
  eq("sold still unchanged after cancel", (await productState(P.tomato)).sold, soldBefore.tomato);
  eq("cart still has items after cancel", (await cartView(ctx)).data?.items?.length, 2);

  // Cancel is idempotent via payments/cancel and never restores stock twice
  const again = await POST("/api/payments/cancel", { token: T, body: { orderId: order._id } });
  eq("re-cancel via payments/cancel 200", again.status, 200);
  eq("re-cancel message", again.data?.message, "This order is already cancelled.");
  const doc = await orderDoc(order._id);
  eq("stockRestored flag true exactly once", doc?.stockRestored, true);
  eq("tomato stock still original after second cancel", (await productState(P.tomato)).stock, tomatoBefore.stock);
  eq("rice stock still original after second cancel", (await productState(P.rice)).stock, riceBefore.stock);
  eq("payments/cancel invalid orderId 400", (await POST("/api/payments/cancel", { token: T, body: { orderId: "abc" } })).data?.message, "Invalid order ID.");
  eq("payments/cancel missing order 404", (await POST("/api/payments/cancel", { token: T, body: { orderId: "6f0000000000000000000099" } })).data?.message, "Order not found.");
  eq("payments/cancel other user's order 404", (await POST("/api/payments/cancel", { token: ctx.tempCustomer.token, body: { orderId: order._id } })).data?.message, "Order not found.");
  eq("checkout for cancelled order 409", (await POST("/api/payments/create-checkout-session", { token: T, body: { orderId: order._id } })).data?.message, "This order can no longer be paid online.");
  eq("cancelled order cannot move to processing", (await PATCH(`/api/orders/${order._id}/status`, { token: ctx.manager1.token, body: { status: "processing" } })).data?.message, "An order that is cancelled cannot be moved to processing.");

  // Empty cart
  await resetCart(ctx);
  eq("order with empty cart 400", (await createOrder(ctx)).data?.message, "Your cart is empty.");

  // Temporary price tamper on server side would only matter for display; server recomputes.
  // Already proven by tampered cart test above.

  await resetCart(ctx);
}

// ---------------------------------------------------------------------------
export async function oversellProtection(ctx) {
  section("E. Oversell protection and stock release");
  const T = ctx.customer.token;

  await resetCart(ctx);
  const honeyBefore = await productState(P.honey);
  const juiceBefore = await productState(P.juice);

  const add = await addCart(ctx, P.honey, 20);
  eq("add honey x20 (whole stock) -> 201", add.status, 201);
  const first = await createOrder(ctx);
  eq("order for whole honey stock 201", first.status, 201);
  const orderH = first.data?.order;
  if (!orderH) return;
  trackOrder(orderH);
  eq("honey stock is now 0", (await productState(P.honey)).stock, 0);
  eq("honey order total 9980 (free delivery)", orderH.totalAmount, 9980);
  eq("honey order delivery 0", orderH.deliveryCharge, 0);

  // Same cart again: cannot oversell
  const second = await createOrder(ctx);
  eq("second order for sold-out honey -> 409", second.status, 409);
  eq("oversell message", second.data?.message, 'Only 0 unit(s) of "Natural Honey" are left in stock.');
  eq("honey stock stays 0 after failed order", (await productState(P.honey)).stock, 0);

  // Remove the sold-out honey from the cart, then add another product from the
  // same store; the failed order must have left the other product's stock untouched.
  const delHoney = await DELETE(`/api/cart/${P.honey}`, { token: T });
  eq("remove sold-out honey from cart 200", delHoney.status, 200);
  const addJuice = await addCart(ctx, P.juice, 3);
  eq("add juice x3 -> 201", addJuice.status, 201);
  eq("failed order leaves juice stock untouched", (await productState(P.juice)).stock, juiceBefore.stock);

  // Cancel the honey order and confirm stock is released exactly once
  const cancel = await POST("/api/payments/cancel", { token: T, body: { orderId: orderH._id } });
  eq("cancel honey order 200", cancel.status, 200);
  eq("cancel pending order message", cancel.data?.message, "Payment cancelled and the order was closed.");
  eq("honey stock released after cancel", (await productState(P.honey)).stock, honeyBefore.stock);
  eq("honey stock not double-released", (await POST("/api/payments/cancel", { token: T, body: { orderId: orderH._id } })).status, 200);
  eq("honey stock after repeat cancel", (await productState(P.honey)).stock, honeyBefore.stock);
  eq("juice stock still untouched", (await productState(P.juice)).stock, juiceBefore.stock);

  // Once released, the cart can be ordered again
  await resetCart(ctx);
  await addCart(ctx, P.honey, 1);
  const retry = await createOrder(ctx);
  eq("order works again after stock release", retry.status, 201);
  if (retry.data?.order) {
    trackOrder(retry.data.order);
    await POST("/api/payments/cancel", { token: T, body: { orderId: retry.data.order._id } });
    eq("honey stock restored after cancel", (await productState(P.honey)).stock, honeyBefore.stock);
  }
  await resetCart(ctx);
}

// ---------------------------------------------------------------------------
export async function paidOrderFlow(ctx) {
  section("F. Stripe Checkout session, webhook, idempotency and fulfilment");
  const T = ctx.customer.token;
  ctx.orders = ctx.orders ?? {};

  await resetCart(ctx);
  const tomatoBefore = await productState(P.tomato);
  const bananaBefore = await productState(P.banana);
  const setup = await addCart(ctx, P.tomato, 2);
  const setup2 = await addCart(ctx, P.banana, 1);
  eq("setup cart subtotal 250", setup2.data?.cart?.summary?.subtotal, 250);
  eq("setup cart delivery 60", setup2.data?.cart?.summary?.deliveryCharge, 60);
  eq("setup cart total 310", setup2.data?.cart?.summary?.total, 310);
  void setup;

  const created = await createOrder(ctx);
  eq("paid-flow order 201", created.status, 201);
  const order = created.data?.order;
  if (!order) return;
  trackOrder(order);
  ctx.orders.paid = order;
  eq("order total 310", order.totalAmount, 310);
  eq("stock reserved tomato", (await productState(P.tomato)).stock, tomatoBefore.stock - 2);
  eq("stock reserved banana", (await productState(P.banana)).stock, bananaBefore.stock - 1);

  // Checkout session endpoint guards
  eq("checkout anonymous -> 401", (await POST("/api/payments/create-checkout-session", { body: { orderId: order._id } })).status, 401);
  eq("checkout manager -> 403", (await POST("/api/payments/create-checkout-session", { token: ctx.manager1.token, body: { orderId: order._id } })).status, 403);
  eq("checkout admin -> 403", (await POST("/api/payments/create-checkout-session", { token: ctx.admin.token, body: { orderId: order._id } })).status, 403);
  eq("checkout invalid orderId -> 400", (await POST("/api/payments/create-checkout-session", { token: T, body: { orderId: "abc" } })).data?.message, "Invalid order ID.");
  eq("checkout missing orderId -> 400", (await POST("/api/payments/create-checkout-session", { token: T, body: {} })).status, 400);
  eq("checkout missing order -> 404", (await POST("/api/payments/create-checkout-session", { token: T, body: { orderId: "6f0000000000000000000099" } })).data?.message, "Order not found.");
  eq("checkout other customer's order -> 404", (await POST("/api/payments/create-checkout-session", { token: ctx.tempCustomer.token, body: { orderId: order._id } })).status, 404);

  // Real Stripe session (or synthetic fallback)
  const session = await ensureSession(ctx, order);
  ctx.stripeReal = session.real;
  check("create-checkout-session returns 201 with Stripe session", session.real, session.res?.status ? { status: session.res.status, message: session.res.data?.message } : "no response");
  if (session.real) {
    check("session id looks like cs_test_", /^cs_test_[A-Za-z0-9_]+$/.test(session.sessionId), session.sessionId);
    check("checkout url points at Stripe", typeof session.url === "string" && session.url.startsWith("https://checkout.stripe.com/"), session.url);
    const persisted = await orderDoc(order._id);
    eq("order stores stripeSessionId", persisted?.stripeSessionId, session.sessionId);
  }
  check("session id available for webhook tests", typeof session.sessionId === "string" && session.sessionId.length > 10);

  // Payments listing & access
  const payList = await GET("/api/payments?limit=50", { token: T });
  eq("customer payments list 200", payList.status, 200);
  const payRecord = findPayment(payList.data, session.sessionId);
  check("payment record created for session", Boolean(payRecord), session.sessionId);
  if (payRecord) {
    eq("payment amount 310", payRecord.amount, 310);
    eq("payment currency bdt", payRecord.currency, "bdt");
    eq("payment status pending", payRecord.status, "pending");
    eq("payment method stripe", payRecord.method, "stripe");
    eq("payment order number matches", payRecord.orderNumber, order.orderNumber);
    eq("payment order status pending", payRecord.orderStatus, "pending");
    check("payment has no card data", payRecord.card === undefined && payRecord.last4 === undefined);
    ctx.paymentRecord = payRecord;
    const payDetail = await GET(`/api/payments/${payRecord._id}`, { token: T });
    eq("owner GET payment 200", payDetail.status, 200);
    eq("owner GET payment status pending", payDetail.data?.payment?.status, "pending");
    eq("admin GET payment 200", (await GET(`/api/payments/${payRecord._id}`, { token: ctx.admin.token })).status, 200);
    eq("other customer GET payment 404", (await GET(`/api/payments/${payRecord._id}`, { token: ctx.tempCustomer.token })).status, 404);
    eq("manager GET payment 404", (await GET(`/api/payments/${payRecord._id}`, { token: ctx.manager1.token })).status, 404);
    eq("payment bad id 404", (await GET("/api/payments/not-an-id", { token: T })).status, 404);
    eq("missing payment 404", (await GET("/api/payments/6f0000000000000000000099", { token: T })).status, 404);
    eq("payments list requires customer", (await GET("/api/payments", { token: ctx.admin.token })).status, 403);
    eq("payments list anonymous 401", (await GET("/api/payments")).status, 401);
  }

  // Verify endpoint (needs a real Stripe session)
  eq("verify invalid session format 400", (await POST("/api/payments/verify", { token: T, body: { sessionId: "not-a-session" } })).data?.message, "Invalid checkout session.");
  eq("verify manager 403", (await POST("/api/payments/verify", { token: ctx.manager1.token, body: { sessionId: session.sessionId } })).status, 403);
  eq("verify missing sessionId 400", (await POST("/api/payments/verify", { token: T, body: {} })).status, 400);
  if (session.real) {
    const verifyPending = await POST("/api/payments/verify", { token: T, body: { sessionId: session.sessionId } });
    eq("verify unpaid session 200", verifyPending.status, 200);
    eq("verify unpaid status pending", verifyPending.data?.status, "pending");
    eq("verify unpaid order pending", verifyPending.data?.order?.orderStatus, "pending");
    const verifyOwner = await POST("/api/payments/verify", { token: ctx.tempCustomer.token, body: { sessionId: session.sessionId } });
    eq("verify by another customer 404", verifyOwner.status, 404);
    const verifyMissing = await POST("/api/payments/verify", { token: T, body: { sessionId: "cs_test_gbdoesnotexist12345" } });
    eq("verify unknown Stripe session 404", verifyMissing.status, 404);
    eq("verify unknown message", verifyMissing.data?.message, "Payment session not found.");
  } else {
    softCheck("real Stripe session available for verify tests", false, "Stripe session creation failed; verify endpoint only partially tested");
  }

  // Webhook signature enforcement
  const rawEvent = JSON.stringify({ id: "evt_invalid", type: "checkout.session.completed", data: { object: {} } });
  eq("webhook without signature 400", (await POST("/api/payments/webhook", { raw: rawEvent, headers: { "content-type": "application/json" } })).status, 400);
  const badSig = await POST("/api/payments/webhook", {
    raw: rawEvent,
    headers: { "content-type": "application/json", "stripe-signature": `t=${Math.floor(Date.now() / 1000)},v1=${"0".repeat(64)}` },
  });
  eq("webhook with bad signature 400", badSig.status, 400);
  eq("webhook bad signature message", badSig.data?.message, "Invalid Stripe webhook signature.");
  const wrongSecret = await sendWebhook("checkout.session.completed", webhookSession(order, session.sessionId), { secret: "whsec_wrong_secret_for_tests" });
  eq("webhook signed with wrong secret 400", wrongSecret.status, 400);
  eq("order still pending after rejected webhooks", (await orderDoc(order._id))?.orderStatus, "pending");

  // Properly signed checkout.session.completed
  const paymentIntent = `pi_test_gb_${RUN}_paid`;
  const completed = await sendWebhook(
    "checkout.session.completed",
    webhookSession(order, session.sessionId, { payment_intent: paymentIntent, payment_status: "paid" }),
  );
  eq("signed webhook accepted 200", completed.status, 200);
  eq("webhook response received true", completed.data?.received, true);

  const afterPaid = await GET(`/api/orders/${order._id}`, { token: T });
  eq("paid order confirmed", afterPaid.data?.order?.orderStatus, "confirmed");
  eq("paid order paymentStatus paid", afterPaid.data?.order?.paymentStatus, "paid");
  check("paid order paidAt set", Boolean(afterPaid.data?.order?.paidAt), afterPaid.data?.order?.paidAt);
  eq("paid statusHistory note", afterPaid.data?.order?.statusHistory?.at(-1)?.note, "Payment confirmed");
  eq("paid order paymentIntentId stored via webhook", (await orderDoc(order._id))?.paymentIntentId, paymentIntent);
  eq("customer allowedTransitions [] after paid", JSON.stringify(afterPaid.data?.allowedTransitions), "[]");
  eq("stock stays reserved after payment: tomato", (await productState(P.tomato)).stock, tomatoBefore.stock - 2);
  eq("stock stays reserved after payment: banana", (await productState(P.banana)).stock, bananaBefore.stock - 1);
  eq("sold incremented for tomato (+2)", (await productState(P.tomato)).sold, tomatoBefore.sold + 2);
  eq("sold incremented for banana (+1)", (await productState(P.banana)).sold, bananaBefore.sold + 1);
  eq("purchased items removed from cart", (await cartView(ctx)).data?.items?.length, 0);

  const payAfter = await GET(`/api/payments/${ctx.paymentRecord?._id}`, { token: T });
  eq("payment record paid", payAfter.data?.payment?.status, "paid");
  eq("payment record has paymentIntentId", payAfter.data?.payment?.paymentIntentId, paymentIntent);
  eq("payment record orderStatus confirmed", payAfter.data?.payment?.orderStatus, "confirmed");

  // Idempotency: duplicate same event id
  const dup = await sendWebhook(
    "checkout.session.completed",
    webhookSession(order, session.sessionId, { payment_intent: paymentIntent, payment_status: "paid" }),
    { eventId: completed.eventId },
  );
  eq("duplicate event id acknowledged 200", dup.status, 200);
  eq("duplicate event does not double-count sold (tomato)", (await productState(P.tomato)).sold, tomatoBefore.sold + 2);
  eq("duplicate event does not double-count sold (banana)", (await productState(P.banana)).sold, bananaBefore.sold + 1);

  // Idempotency: same session in a new event
  const replayed = await sendWebhook(
    "checkout.session.completed",
    webhookSession(order, session.sessionId, { payment_intent: paymentIntent, payment_status: "paid" }),
  );
  eq("replayed completed event for same session 200", replayed.status, 200);
  eq("replayed event does not double-count sold (tomato)", (await productState(P.tomato)).sold, tomatoBefore.sold + 2);
  eq("replayed event leaves stock reserved", (await productState(P.tomato)).stock, tomatoBefore.stock - 2);
  eq("replayed event keeps order confirmed", (await orderDoc(order._id))?.orderStatus, "confirmed");

  // Unpaid checkout.session.completed must not confirm the order
  // (covered on order S below if Stripe is reachable)

  // Paid order guards
  eq("create-checkout-session on paid order 409", (await POST("/api/payments/create-checkout-session", { token: T, body: { orderId: order._id } })).data?.message, "This order has already been paid.");
  eq("payments/cancel on paid order 409", (await POST("/api/payments/cancel", { token: T, body: { orderId: order._id } })).data?.message, "This order has already been paid.");
  eq("customer cannot cancel paid order", (await PATCH(`/api/orders/${order._id}/status`, { token: T, body: { status: "cancelled" } })).data?.message, "This order can no longer be cancelled online. Please contact support.");
  eq("manager cannot cancel paid order", (await PATCH(`/api/orders/${order._id}/status`, { token: ctx.manager1.token, body: { status: "cancelled" } })).data?.message, "Paid orders cannot be cancelled from the dashboard. Contact support for a refund.");
  eq("customer cannot advance status", (await PATCH(`/api/orders/${order._id}/status`, { token: T, body: { status: "processing" } })).data?.message, "You can only cancel an order.");
  eq("manager cannot skip confirmed -> shipped", (await PATCH(`/api/orders/${order._id}/status`, { token: ctx.manager1.token, body: { status: "shipped" } })).data?.message, "An order that is confirmed cannot be moved to shipped.");
  eq("other manager cannot update status", (await PATCH(`/api/orders/${order._id}/status`, { token: ctx.manager2.token, body: { status: "processing" } })).status, 403);

  // Fulfilment flow: confirmed -> processing -> shipped -> delivered
  const processing = await PATCH(`/api/orders/${order._id}/status`, { token: ctx.manager1.token, body: { status: "processing" } });
  eq("confirmed -> processing 200", processing.status, 200);
  eq("processing message", processing.data?.message, "Order marked as processing.");
  eq("order is processing", processing.data?.order?.orderStatus, "processing");
  eq("store statusHistory note", processing.data?.order?.statusHistory?.at(-1)?.note, "Status updated by store");
  eq("processing allowedTransitions [shipped]", JSON.stringify(processing.data?.allowedTransitions), JSON.stringify(["shipped"]));
  eq("processing -> processing 409", (await PATCH(`/api/orders/${order._id}/status`, { token: ctx.manager1.token, body: { status: "processing" } })).data?.message, "The order is already processing.");
  eq("processing -> delivered skipped 409", (await PATCH(`/api/orders/${order._id}/status`, { token: ctx.manager1.token, body: { status: "delivered" } })).status, 409);

  const shipped = await PATCH(`/api/orders/${order._id}/status`, { token: ctx.manager1.token, body: { status: "shipped" } });
  eq("processing -> shipped 200", shipped.status, 200);
  eq("shipped allowedTransitions [delivered]", JSON.stringify(shipped.data?.allowedTransitions), JSON.stringify(["delivered"]));
  const delivered = await PATCH(`/api/orders/${order._id}/status`, { token: ctx.manager1.token, body: { status: "delivered" } });
  eq("shipped -> delivered 200", delivered.status, 200);
  eq("order delivered", delivered.data?.order?.orderStatus, "delivered");
  eq("delivered allowedTransitions []", JSON.stringify(delivered.data?.allowedTransitions), "[]");
  eq("delivered -> processing 409", (await PATCH(`/api/orders/${order._id}/status`, { token: ctx.manager1.token, body: { status: "processing" } })).data?.message, "An order that is delivered cannot be moved to processing.");
  eq("admin view of delivered order", (await GET(`/api/orders/${order._id}`, { token: ctx.admin.token })).data?.order?.orderStatus, "delivered");
  eq("customer view of delivered order", (await GET(`/api/orders/${order._id}`, { token: T })).data?.order?.orderStatus, "delivered");
  eq("statusHistory grew through fulfilment", (await orderDoc(order._id))?.statusHistory?.map((h) => h.status).join(">"), "pending>confirmed>processing>shipped>delivered");
  eq("cart still empty after paid flow", (await cartView(ctx)).data?.items?.length, 0);

  // Customer overview now reflects the delivered paid order
  const overview = await GET("/api/me/overview", { token: T });
  const ost = overview.data?.stats ?? {};
  check("overview totalOrders >= 1", ost.totalOrders >= 1, ost);
  check("overview completedOrders >= 1", ost.completedOrders >= 1, ost);
  check("overview totalSpent >= 310", ost.totalSpent >= 310, ost);
  check("overview recentOrders contains paid order", overview.data?.recentOrders?.some((o) => o._id === order._id), overview.data?.recentOrders);

  await resetCart(ctx);
}

// ---------------------------------------------------------------------------
export async function expiredOrderFlow(ctx) {
  section("G. Checkout expiry releases stock once and blocks late capture effects");
  const T = ctx.customer.token;

  // --- G1: a session that simply expires -------------------------------------
  await resetCart(ctx);
  const milkBefore = await productState(P.milk);
  await addCart(ctx, P.milk, 2);
  const created = await createOrder(ctx);
  eq("expiry order 201", created.status, 201);
  const order = created.data?.order;
  if (!order) return;
  trackOrder(order);
  ctx.orders.expired = order;
  eq("milk order total 240", order.totalAmount, 240);
  eq("milk stock reserved", (await productState(P.milk)).stock, milkBefore.stock - 2);

  const session = await ensureSession(ctx, order);
  check("expiry order has Stripe session", session.real, session.res?.status ? { status: session.res.status, message: session.res.data?.message } : "fallback");

  const expired = await sendWebhook(
    "checkout.session.expired",
    webhookSession(order, session.sessionId, { payment_status: "unpaid", status: "expired" }),
  );
  eq("expired webhook 200", expired.status, 200);

  const after = await GET(`/api/orders/${order._id}`, { token: T });
  eq("expired order cancelled", after.data?.order?.orderStatus, "cancelled");
  eq("expired order paymentStatus cancelled", after.data?.order?.paymentStatus, "cancelled");
  eq("expired statusHistory note", after.data?.order?.statusHistory?.at(-1)?.note, "Checkout session expired");
  check("expired order cancelledAt set", Boolean(after.data?.order?.cancelledAt));
  eq("milk stock restored after expiry", (await productState(P.milk)).stock, milkBefore.stock);
  eq("milk sold unchanged after expiry", (await productState(P.milk)).sold, milkBefore.sold);

  const pays = await GET("/api/payments?limit=50", { token: T });
  const rec = findPayment(pays.data, session.sessionId);
  eq("payment record marked cancelled after expiry", rec?.status, "cancelled");

  // Duplicate expiry must not release stock twice
  const expiredAgain = await sendWebhook(
    "checkout.session.expired",
    webhookSession(order, session.sessionId, { payment_status: "unpaid", status: "expired" }),
  );
  eq("second expired webhook (new event) 200", expiredAgain.status, 200);
  eq("milk stock not double-restored", (await productState(P.milk)).stock, milkBefore.stock);
  eq("milk sold still unchanged", (await productState(P.milk)).sold, milkBefore.sold);
  eq("expired order cannot be paid online 409", (await POST("/api/payments/create-checkout-session", { token: T, body: { orderId: order._id } })).data?.message, "This order can no longer be paid online.");

  // --- G2: an expired session that is somehow paid late ----------------------
  await resetCart(ctx);
  const onionBefore = await productState(P.onion);
  const addOnion = await addCart(ctx, P.onion, 1);
  eq("late-capture setup add onion 201", addOnion.status, 201);
  const created2 = await createOrder(ctx);
  eq("late-capture order 201", created2.status, 201);
  const order2 = created2.data?.order;
  if (!order2) return;
  trackOrder(order2);
  ctx.orders.lateExpired = order2;
  eq("onion stock reserved", (await productState(P.onion)).stock, onionBefore.stock - 1);

  const session2 = await ensureSession(ctx, order2);
  check("late-capture order has Stripe session", session2.real, session2.res?.status ? { status: session2.res.status, message: session2.res.data?.message } : "fallback");

  const expired2 = await sendWebhook(
    "checkout.session.expired",
    webhookSession(order2, session2.sessionId, { payment_status: "unpaid", status: "expired" }),
  );
  eq("late-capture order expiry webhook 200", expired2.status, 200);
  eq("late-capture order cancelled on expiry", (await orderDoc(order2._id))?.orderStatus, "cancelled");
  eq("onion stock restored on expiry", (await productState(P.onion)).stock, onionBefore.stock);
  const pays2 = (await GET("/api/payments?limit=50", { token: T })).data?.items ?? [];
  eq("late-capture payment cancelled on expiry", findPayment({ items: pays2 }, session2.sessionId)?.status, "cancelled");

  // A late completed event must never confirm an expired/cancelled order.
  const late = await sendWebhook(
    "checkout.session.completed",
    webhookSession(order2, session2.sessionId, { payment_status: "paid", status: "complete" }),
  );
  eq("late completed webhook acknowledged 200", late.status, 200);
  eq("cancelled order remains cancelled after late completed event", (await orderDoc(order2._id))?.orderStatus, "cancelled");
  eq("cancelled order paymentStatus remains cancelled", (await orderDoc(order2._id))?.paymentStatus, "cancelled");
  eq("onion stock still original after late completed", (await productState(P.onion)).stock, onionBefore.stock);
  eq("onion sold still unchanged after late completed", (await productState(P.onion)).sold, onionBefore.sold);
  // The captured money is still recorded on the payment so support can refund it.
  const pays3 = (await GET("/api/payments?limit=50", { token: T })).data?.items ?? [];
  eq("late captured payment is recorded as paid for refund follow-up", findPayment({ items: pays3 }, session2.sessionId)?.status, "paid");
  eq("late-capture order still cannot be paid again 409", (await POST("/api/payments/create-checkout-session", { token: T, body: { orderId: order2._id } })).data?.message, "This order can no longer be paid online.");

  await resetCart(ctx);
}

// ---------------------------------------------------------------------------
export async function failedPaymentFlow(ctx) {
  section("H. Asynchronous payment failure releases stock");
  const T = ctx.customer.token;
  await resetCart(ctx);
  const oilBefore = await productState(P.oil);
  await addCart(ctx, P.oil, 1);
  const created = await createOrder(ctx);
  eq("failure order 201", created.status, 201);
  const order = created.data?.order;
  if (!order) return;
  trackOrder(order);
  ctx.orders.failed = order;
  eq("oil order total 225", order.totalAmount, 225);
  eq("oil stock reserved", (await productState(P.oil)).stock, oilBefore.stock - 1);

  const session = await ensureSession(ctx, order);
  check("failed-payment order has Stripe session", session.real, session.res?.status ? { status: session.res.status, message: session.res.data?.message } : "fallback");

  const failed = await sendWebhook(
    "checkout.session.async_payment_failed",
    webhookSession(order, session.sessionId, { payment_status: "unpaid", status: "complete" }),
  );
  eq("async_payment_failed webhook 200", failed.status, 200);

  const after = await GET(`/api/orders/${order._id}`, { token: T });
  eq("failed order cancelled", after.data?.order?.orderStatus, "cancelled");
  eq("failed order paymentStatus failed", after.data?.order?.paymentStatus, "failed");
  eq("failed payment statusHistory note", after.data?.order?.statusHistory?.at(-1)?.note, "Payment failed");
  eq("oil stock restored after failure", (await productState(P.oil)).stock, oilBefore.stock);
  eq("oil sold unchanged after failure", (await productState(P.oil)).sold, oilBefore.sold);
  const pays = await GET("/api/payments?limit=50", { token: T });
  eq("payment record marked failed", findPayment(pays.data, session.sessionId)?.status, "failed");
  eq("failed order cannot move to processing", (await PATCH(`/api/orders/${order._id}/status`, { token: ctx.manager2.token, body: { status: "processing" } })).status, 409);

  await resetCart(ctx);
}

// ---------------------------------------------------------------------------
export async function staleSessionFlow(ctx) {
  section("I. Stale Checkout Session cannot confirm the order");
  if (!ctx.stripeReal) {
    softCheck("stale session guard tested live", false, "Stripe session creation unavailable; stale-session path skipped");
    return;
  }

  const T = ctx.customer.token;
  await resetCart(ctx);
  const breadBefore = await productState(P.bread);
  await addCart(ctx, P.bread, 1);
  const created = await createOrder(ctx);
  eq("stale-flow order 201", created.status, 201);
  const order = created.data?.order;
  if (!order) return;
  trackOrder(order);
  ctx.orders.stale = order;

  const s1 = await ensureSession(ctx, order);
  if (!s1.real) {
    softCheck("first session for stale test is real", false, s1.res?.data);
    await resetCart(ctx);
    return;
  }
  const second = await POST("/api/payments/create-checkout-session", { token: T, body: { orderId: order._id } });
  eq("retry checkout creates a new session 201", second.status, 201);
  const s2 = second.data?.sessionId;
  check("second session id differs from first", typeof s2 === "string" && s2 !== s1.sessionId, { s1: s1.sessionId, s2 });

  if (typeof s2 === "string" && s2 !== s1.sessionId) {
    eq("order now points to the newest session", (await orderDoc(order._id))?.stripeSessionId, s2);

    // Paying the old (expired) session must not confirm the order
    const stalePaid = await sendWebhook(
      "checkout.session.completed",
      webhookSession(order, s1.sessionId, { payment_status: "paid", payment_intent: `pi_test_gb_${RUN}_stale` }),
    );
    eq("stale session paid webhook 200", stalePaid.status, 200);
    const stillPending = await orderDoc(order._id);
    eq("stale session does not confirm the order", stillPending?.orderStatus, "pending");
    eq("stale session does not mark order paid", stillPending?.paymentStatus, "pending");
    eq("bread stock still reserved (not sold) after stale event", (await productState(P.bread)).stock, breadBefore.stock - 1);
    eq("bread sold unchanged after stale event", (await productState(P.bread)).sold, breadBefore.sold);
    const pays = (await GET("/api/payments?limit=50", { token: T })).data?.items ?? [];
    eq("stale session payment is recorded as paid", findPayment({ items: pays }, s1.sessionId)?.status, "paid");
    eq("newest session payment still pending", findPayment({ items: pays }, s2)?.status, "pending");
    eq("cart still holds bread after stale event", (await cartView(ctx)).data?.items?.length, 1);

    // Paying the current session confirms the order
    const realPaid = await sendWebhook(
      "checkout.session.completed",
      webhookSession(order, s2, { payment_status: "paid", payment_intent: `pi_test_gb_${RUN}_current` }),
    );
    eq("current session paid webhook 200", realPaid.status, 200);
    const confirmed = await orderDoc(order._id);
    eq("current session confirms the order", confirmed?.orderStatus, "confirmed");
    eq("current session marks the order paid", confirmed?.paymentStatus, "paid");
    eq("bread sold incremented once", (await productState(P.bread)).sold, breadBefore.sold + 1);
    eq("bread stock remains reserved after payment", (await productState(P.bread)).stock, breadBefore.stock - 1);
    eq("bread removed from cart after payment", (await cartView(ctx)).data?.items?.length, 0);
  }
  await resetCart(ctx);
}
