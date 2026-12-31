import { ObjectId } from "mongodb";

import {
  categories,
  products,
  stores,
  users,
} from "./db.js";

/**
 * GreenBasket seed script (idempotent).
 *
 * Demo accounts are created through the Next.js Better Auth endpoint, so the
 * password hashes match what Better Auth expects. Start the client first:
 *   1) cd greenbasket-client && npm run dev
 *   2) cd greenbasket-server && npm run seed
 *
 * Then the script fills the catalogue with categories, demo stores and
 * grocery products. Re-running it never duplicates records.
 */

const CLIENT_URL = (process.env.CLIENT_URL || "http://localhost:3000").replace(/\/+$/, "");

const DEMO_USERS = [
  {
    name: "GreenBasket Admin",
    email: "admin@greenbasket.com",
    password: "Admin@12345",
    role: "admin",
    phone: "+8801700000001",
    address: "GreenBasket HQ, Dhaka",
  },
  {
    name: "Rahim Uddin",
    email: "manager@greenbasket.com",
    password: "Manager@12345",
    role: "manager",
    phone: "+8801711111111",
    address: "Dhanmondi, Dhaka",
  },
  {
    name: "Karim Ahmed",
    email: "manager2@greenbasket.com",
    password: "Manager@12345",
    role: "manager",
    phone: "+8801722222222",
    address: "Uttara, Dhaka",
  },
  {
    name: "Nusrat Jahan",
    email: "manager3@greenbasket.com",
    password: "Manager@12345",
    role: "manager",
    phone: "+8801733333333",
    address: "Mirpur, Dhaka",
  },
  {
    name: "Sadia Islam",
    email: "customer@greenbasket.com",
    password: "Customer@12345",
    role: "customer",
    phone: "+8801811111111",
    address: "House 12, Road 5, Dhanmondi, Dhaka 1205",
  },
];

async function ensureDemoUser(demo) {
  const existing = await users.findOne({ email: demo.email });

  if (!existing) {
    let status = 0;
    let text = "";

    try {
      const response = await fetch(`${CLIENT_URL}/api/auth/sign-up/email`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: CLIENT_URL,
        },
        body: JSON.stringify({
          name: demo.name,
          email: demo.email,
          password: demo.password,
        }),
      });
      status = response.status;
      text = await response.text();
    } catch (error) {
      throw new Error(
        `Could not reach ${CLIENT_URL}/api/auth/sign-up/email. Start the Next.js client (npm run dev) before running the seed. (${error.message})`,
      );
    }

    const created = await users.findOne({ email: demo.email });
    if (!created) {
      throw new Error(
        `Could not create demo user ${demo.email} (HTTP ${status}): ${text.slice(0, 160)}`,
      );
    }
  }

  const user = await users.findOne({ email: demo.email });

  await users.updateOne(
    { _id: user._id },
    {
      $set: {
        role: demo.role,
        status: "active",
        emailVerified: true,
        phone: demo.phone,
        address: demo.address,
        updatedAt: new Date(),
      },
    },
  );

  return users.findOne({ _id: user._id });
}

const DEMO_STORES = [
  {
    _id: new ObjectId("6c0000000000000000000001"),
    managerEmail: "manager@greenbasket.com",
    storeName: "Rahim's Fresh Bazar",
    description:
      "Fresh vegetables, fruits, dairy and daily essentials sourced from local farmers every morning.",
    location: "Dhanmondi, Dhaka",
    image: "/images/banners/slider-1.jpg",
    status: "approved",
  },
  {
    _id: new ObjectId("6c0000000000000000000002"),
    managerEmail: "manager2@greenbasket.com",
    storeName: "Karim Organic Farm",
    description:
      "Organic pantry staples, spices, snacks and breakfast favourites delivered straight to your door.",
    location: "Uttara, Dhaka",
    image: "/images/banners/slider-3.jpg",
    status: "approved",
  },
  {
    _id: new ObjectId("6c0000000000000000000003"),
    managerEmail: "manager3@greenbasket.com",
    storeName: "Nusrat Daily Mart",
    description: "A neighbourhood daily grocery store waiting for marketplace approval.",
    location: "Mirpur, Dhaka",
    image: "/images/banners/slider-2.jpg",
    status: "pending",
  },
];

const DEMO_CATEGORIES = [
  ["6b0000000000000000000001", "Vegetables & Herbs", "vegetables", "Farm-fresh vegetables and leafy greens picked daily.", "/images/products/tomatoes.jpg"],
  ["6b0000000000000000000002", "Fruits", "fruits", "Seasonal local and imported fruits for the whole family.", "/images/products/mangoes.jpg"],
  ["6b0000000000000000000003", "Dairy & Eggs", "dairy-eggs", "Milk, butter, eggs and everyday breakfast essentials.", "/images/products/milk.jpg"],
  ["6b0000000000000000000004", "Rice, Dal & Grains", "rice-grains", "Everyday rice, lentils, nuts and pantry grains.", "/images/products/rice.jpg"],
  ["6b0000000000000000000005", "Oil & Spices", "oil-spices", "Cooking oil, turmeric and aromatic spice blends.", "/images/products/oil.jpg"],
  ["6b0000000000000000000006", "Meat & Fish", "meat-fish", "Fresh chicken and fish, cleaned and ready to cook.", "/images/products/chicken.jpg"],
  ["6b0000000000000000000007", "Snacks & Beverages", "snacks-beverages", "Tea, juice, cookies, nuts and tasty treats.", "/images/products/tea.jpg"],
  ["6b0000000000000000000008", "Bakery & Breakfast", "bakery-breakfast", "Bread, oats, honey and wholesome morning picks.", "/images/products/bread.jpg"],
];

const PRODUCT_SEED = [
  // [name, categorySlug, storeIndex (0/1), price, discountPrice, stock, unit, image, description, sold, status]
  ["Fresh Tomatoes", "vegetables", 0, 80, 65, 60, "1 kg", "/images/products/tomatoes.jpg", "Hand-picked ripe red tomatoes from local farms, sold fresh by the kilogram.", 148, "active"],
  ["Green Spinach (Palong Shak)", "vegetables", 0, 40, null, 80, "500 g", "/images/products/spinach.jpg", "Tender leafy spinach bunches, washed and tied fresh for the day.", 96, "active"],
  ["Red Onions", "vegetables", 0, 95, 85, 100, "1 kg", "/images/products/onions.jpg", "Firm, flavourful red onions ideal for curries, bhuna and salads.", 132, "active"],
  ["Potatoes", "vegetables", 0, 45, null, 150, "1 kg", "/images/products/potatoes.jpg", "Smooth, all-purpose potatoes for everyday cooking.", 171, "active"],
  ["Green & Red Chilies", "vegetables", 0, 35, null, 40, "250 g", "/images/products/chilies.jpg", "Bright fresh chilies for a kick of heat in every dish.", 64, "active"],
  ["Ripe Mangoes", "fruits", 0, 180, 150, 35, "1 kg", "/images/products/mangoes.jpg", "Sweet, fragrant seasonal mangoes picked at peak ripeness.", 210, "active"],
  ["Bananas (Sagor)", "fruits", 0, 120, null, 50, "1 dozen", "/images/products/bananas.jpg", "Naturally ripened bananas, rich in energy and perfect for breakfast.", 118, "active"],
  ["Red Apples", "fruits", 0, 260, 230, 30, "1 kg", "/images/products/apples.jpg", "Crisp, juicy red apples imported from the hills.", 87, "active"],
  ["Fresh Milk", "dairy-eggs", 0, 90, null, 40, "1 litre", "/images/products/milk.jpg", "Pure, creamy fresh milk collected from local dairy farms.", 124, "active"],
  ["Farm Eggs", "dairy-eggs", 0, 145, 130, 60, "1 dozen", "/images/products/eggs.jpg", "Farm-fresh brown eggs, carefully packed to arrive unbroken.", 143, "active"],
  ["Salted Butter", "dairy-eggs", 0, 320, null, 25, "200 g", "/images/products/butter.jpg", "Smooth, creamy salted butter for toast, baking and cooking.", 41, "active"],
  ["Miniket Rice", "rice-grains", 0, 410, 385, 70, "5 kg", "/images/products/rice.jpg", "Premium polished miniket rice with fragrant, fluffy grains.", 136, "active"],
  ["Roasted Peanuts", "rice-grains", 0, 180, null, 80, "500 g", "/images/products/peanuts.jpg", "Lightly roasted and salted peanuts, a crunchy protein-rich snack.", 58, "active"],
  ["Premium Almonds", "rice-grains", 0, 420, 390, 40, "250 g", "/images/products/almonds.jpg", "Hand-selected crunchy almonds packed with natural goodness.", 52, "active"],
  ["Broiler Chicken (Dressed)", "meat-fish", 0, 210, 195, 25, "1 kg", "/images/products/chicken.jpg", "Fresh dressed broiler chicken, cleaned and cut for cooking.", 77, "active"],
  ["Fresh Fish Assortment", "meat-fish", 0, 380, 350, 18, "1 kg", "/images/products/fish.jpg", "A fresh catch of the day, kept chilled from market to doorstep.", 39, "active"],
  ["Soybean Cooking Oil", "oil-spices", 1, 165, null, 90, "1 litre", "/images/products/oil.jpg", "Light, refined soybean oil for everyday frying and cooking.", 105, "active"],
  ["Turmeric Powder", "oil-spices", 1, 90, null, 55, "200 g", "/images/products/turmeric.jpg", "Bright, aromatic turmeric powder ground from premium roots.", 73, "active"],
  ["Mixed Whole Spices", "oil-spices", 1, 220, 195, 45, "100 g", "/images/products/chili-powder.jpg", "A fragrant pantry blend of whole spices for rich curries.", 61, "active"],
  ["Premium Tea (Sylhet)", "snacks-beverages", 1, 230, null, 35, "400 g", "/images/products/tea.jpg", "Strong, full-bodied black tea leaves from Sylhet gardens.", 94, "active"],
  ["Orange Juice", "snacks-beverages", 1, 180, 150, 30, "1 litre", "/images/products/orange-juice.jpg", "Chilled, refreshing orange juice with no added preservatives.", 48, "active"],
  ["Butter Cookies", "snacks-beverages", 1, 180, 160, 40, "300 g", "/images/products/cookies.jpg", "Golden, crumbly butter cookies baked fresh in small batches.", 67, "active"],
  ["Whole Wheat Bread", "bakery-breakfast", 1, 55, null, 40, "500 g", "/images/products/bread.jpg", "Soft whole wheat loaf baked daily for a wholesome breakfast.", 102, "active"],
  ["Rolled Oats", "bakery-breakfast", 1, 210, null, 35, "500 g", "/images/products/oats.jpg", "Whole grain rolled oats for a warm, filling breakfast bowl.", 56, "active"],
  ["Natural Honey", "bakery-breakfast", 1, 550, 499, 20, "500 g", "/images/products/honey.jpg", "Raw, unfiltered natural honey with a rich floral aroma.", 89, "active"],
  ["Rose Syrup (Rooh Afza)", "snacks-beverages", 1, 190, null, 0, "750 ml", "/images/products/orange-juice.jpg", "Classic rose-flavoured syrup for chilled summer drinks. Currently out of stock.", 33, "active"],
];

async function main() {
  console.log("Seeding GreenBasket demo data...");

  const demoUsers = {};
  for (const demo of DEMO_USERS) {
    demoUsers[demo.email] = await ensureDemoUser(demo);
    console.log(`  Account ready: ${demo.email} (${demo.role})`);
  }

  const now = new Date();

  for (const store of DEMO_STORES) {
    const manager = demoUsers[store.managerEmail];

    await stores.updateOne(
      { _id: store._id },
      {
        $set: {
          managerId: manager._id,
          storeName: store.storeName,
          description: store.description,
          location: store.location,
          image: store.image,
          status: store.status,
          updatedAt: now,
        },
        $setOnInsert: { createdAt: now },
      },
      { upsert: true },
    );
  }
  console.log(`  Stores ready: ${DEMO_STORES.length}`);

  const categoryMap = new Map();
  for (const [id, name, slug, description, image] of DEMO_CATEGORIES) {
    await categories.updateOne(
      { _id: new ObjectId(id) },
      {
        $set: { name, slug, description, image, status: "active", updatedAt: now },
        $setOnInsert: { createdAt: now },
      },
      { upsert: true },
    );
    categoryMap.set(slug, new ObjectId(id));
  }
  console.log(`  Categories ready: ${DEMO_CATEGORIES.length}`);

  let productIndex = 0;
  for (const [name, categorySlug, storeIndex, price, discountPrice, stock, unit, image, description, sold, status] of PRODUCT_SEED) {
    productIndex += 1;
    const productId = new ObjectId(`6d000000000000000000${String(productIndex).padStart(4, "0")}`);
    const effectivePrice = discountPrice !== null && discountPrice < price ? discountPrice : price;
    const discountPercent =
      discountPrice !== null && discountPrice < price
        ? Math.round(((price - discountPrice) / price) * 100)
        : 0;

    await products.updateOne(
      { _id: productId },
      {
        $set: {
          storeId: DEMO_STORES[storeIndex]._id,
          categoryId: categoryMap.get(categorySlug),
          name,
          description,
          price,
          discountPrice,
          effectivePrice,
          discountPercent,
          image,
          stock,
          unit,
          status,
          sold,
          updatedAt: now,
        },
        $setOnInsert: { createdAt: now },
      },
      { upsert: true },
    );
  }
  console.log(`  Products ready: ${PRODUCT_SEED.length}`);

  console.log("\nSeed complete. Demo logins (email / password):");
  for (const demo of DEMO_USERS) {
    console.log(`  ${demo.role.padEnd(8)} ${demo.email} / ${demo.password}`);
  }
}

main()
  .then(() => process.exit(0))
  .catch((error) => {
    console.error("Seed failed:", error.message);
    process.exit(1);
  });
