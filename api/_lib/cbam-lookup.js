/**
 * Server-side CBAM lookup for /api/precursors.
 * Reuses calculator JSON data (single source of truth).
 */
import fs from "node:fs";
import path from "node:path";
import { createCalculator } from "../../apps/site/calculator/engine.mjs";

// Vercel compiles API modules to CJS. import.meta.url is empty there, and
// fileURLToPath throws while this module is still loading, so every request
// dies as FUNCTION_INVOCATION_FAILED before the handler runs.
// process.cwd() is /var/task on Vercel and the repo root locally.
const dataDir = path.join(process.cwd(), "apps/site/calculator/data");

function readJson(name) {
  return JSON.parse(fs.readFileSync(path.join(dataDir, name), "utf8"));
}

let cached = null;

export function getCalculatorLookup() {
  if (cached) return cached;
  const parameters = readJson("parameters.json");
  const cnCodes = readJson("cn-codes.json");
  const benchmarks = readJson("benchmarks.json");
  const defaultValues = readJson("default-values.json");
  const actualValues = readJson("actual-values.json");
  const actualFull = readJson("actual-full.json");
  const calculator = createCalculator({
    parameters,
    cnCodes,
    benchmarks,
    defaultValues,
    actualValues,
    actualFull,
  });
  cached = {
    calculator,
    cnCodes,
    actualFull,
    getDefaultEmission: calculator.getDefaultEmission,
    getPrecursorBenchmark: calculator.getPrecursorBenchmark,
    getCnCodeInfo: calculator.getCnCodeInfo,
  };
  return cached;
}
