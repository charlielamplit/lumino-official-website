import { createRequire } from "node:module";

const require = createRequire(import.meta.url);

// Keep the target literal so Vercel includes the repository in each API bundle.
export const platformDb = require("../../packages/platform/db/index.js");
