// GreenBasket end-to-end integration suite (live HTTP + white-box DB checks).
// Run with both servers up: npm run test:integration
import {
  mongo,
  db,
  ObjectId,
  login,
  signUp,
  cleanupTracked,
  results,
  section,
} from "./lib.mjs";
import {
  publicCatalogue,
  authAndRoles,
  cartRules,
  ordersAndStock,
  oversellProtection,
  paidOrderFlow,
  expiredOrderFlow,
  failedPaymentFlow,
  staleSessionFlow,
} from "./core.mjs";
import {
  managerApis,
  adminApis,
  lifecycle,
  uploads,
  chatbot,
} from "./manage.mjs";

const DEMO = {
  customer: ["customer@greenbasket.com", "Customer@12345"],
  manager1: ["manager@greenbasket.com", "Manager@12345"],
  manager2: ["manager2@greenbasket.com", "Manager@12345"],
  manager3: ["manager3@greenbasket.com", "Manager@12345"],
  admin: ["admin@greenbasket.com", "Admin@12345"],
};

async function main() {
  section("Setup: sign in demo accounts");
  const accounts = {};
  for (const [key, [email, password]] of Object.entries(DEMO)) {
    const acct = await login(email, password);
    accounts[key] = acct;
    console.log(
      `  ${key}: status=${acct.status} role=${acct.role} userId=${acct.userId} token=${acct.token ? "yes" : "NO"}`,
    );
    if (acct.status !== 200 || !acct.token) {
      throw new Error(`Cannot sign in ${email} (status ${acct.status}). Re-run the seed and try again.`);
    }
  }

  // Snapshot the demo customer's cart so the run leaves no residue.
  const customerUserId = new ObjectId(accounts.customer.userId);
  const cartSnapshot = await db.collection("carts").findOne({ userId: customerUserId });

  const ctx = {
    customer: accounts.customer,
    manager1: accounts.manager1,
    manager2: accounts.manager2,
    manager3: accounts.manager3,
    admin: accounts.admin,
    signUp,
    fallbackSeq: 0,
    orders: {},
  };

  const sections = [
    ["A", publicCatalogue],
    ["B", authAndRoles],
    ["C", cartRules],
    ["D", ordersAndStock],
    ["E", oversellProtection],
    ["F", paidOrderFlow],
    ["G", expiredOrderFlow],
    ["H", failedPaymentFlow],
    ["I", staleSessionFlow],
    ["J", managerApis],
    ["K", adminApis],
    ["L", lifecycle],
    ["M", uploads],
    ["N", chatbot],
  ];

  let fatal = null;
  try {
    for (const [name, fn] of sections) {
      try {
        await fn(ctx);
      } catch (error) {
        fatal = fatal ?? error;
        results.fail += 1;
        results.failures.push(`Section ${name} crashed: ${error?.message ?? error}`);
        console.error(`\n!! Section ${name} crashed:`, error?.stack ?? error);
      }
    }
  } finally {
    section("Cleanup (only records created by this run)");
    try {
      const deleted = await cleanupTracked(cartSnapshot);
      console.log("  deleted:", JSON.stringify(deleted));
    } catch (error) {
      console.error("  cleanup failed:", error?.message ?? error);
    }
  }

  section("Summary");
  console.log(`  passed: ${results.pass}`);
  console.log(`  failed: ${results.fail}`);
  console.log(`  warnings: ${results.soft}`);
  if (results.failures.length > 0) {
    console.log("\nFailures:");
    for (const failure of results.failures) console.log(`  - ${failure}`);
  }
  if (results.softs.length > 0) {
    console.log("\nWarnings:");
    for (const warning of results.softs) console.log(`  - ${warning}`);
  }
  if (ctx.stripeReal === false) {
    console.log("\nNOTE: Stripe Checkout Session creation failed; verify/stale-session paths ran in fallback mode.");
  }
  if (ctx.uploadUrl) console.log(`\n  test upload: ${ctx.uploadUrl}`);

  await mongo.close();
  process.exitCode = results.fail > 0 || fatal ? 1 : 0;
}

main().catch(async (error) => {
  console.error("FATAL:", error?.stack ?? error);
  try {
    await mongo.close();
  } catch {
    // ignore
  }
  process.exit(1);
});
