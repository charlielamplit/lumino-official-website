#!/usr/bin/env node
// Controlled one-time account creation. No password is printed or stored in Git.
// Without PORTAL_CUSTOMER_PASSWORD a real customer gets a one-time setup link instead.
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const db = require(path.join(root, "packages/platform/db/index.js"));

const input = {
  email: process.env.PORTAL_CUSTOMER_EMAIL,
  password: process.env.PORTAL_CUSTOMER_PASSWORD,
  name: process.env.PORTAL_CUSTOMER_NAME,
  tenantSlug: process.env.PORTAL_TENANT_SLUG,
  tenantName: process.env.PORTAL_TENANT_NAME,
  isDemo: process.env.PORTAL_DEMO_ACCOUNT === "1",
};
db.assertPostgresMode();
try {
  await db.migrate();
  if (!input.password && !input.isDemo) {
    // Preferred for real customers: no password is chosen here. The administrator sets one
    // through a one-time link (72 hours), which this prints for the operator to pass on.
    const result = await db.createCustomer({ userId: null, email: "operator-script", roles: ["ops"] }, { tenantName: input.tenantName, adminEmail: input.email, adminName: input.name });
    const base = String(process.env.PORTAL_PUBLIC_URL || "https://luminoyou.cn/portal/").replace(/\?.*$/, "");
    console.log(JSON.stringify({ tenantId: result.tenantId, userId: result.userId, existingAccount: result.existingAccount,
      setupLink: result.link ? `${base}?setup=${encodeURIComponent(result.link.token)}` : null, expiresAt: result.link?.expiresAt || null }));
  } else {
    const result = await db.provisionPortalAccount(input);
    console.log(JSON.stringify({ userId: result.user.id, email: result.user.email, tenantId: result.tenant.id, tenantSlug: result.tenant.slug, isDemo: result.tenant.is_demo }));
  }
} finally {
  await db.closePool();
}
