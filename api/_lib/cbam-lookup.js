/**
 * Server-side CBAM lookup for /api/precursors.
 * Reuses calculator JSON data (single source of truth).
 */
import fs from "node:fs";
import path from "node:path";

// Vercel compiles API modules to CJS. A static import of the calculator's
// ESM (.mjs) engine becomes require() and throws ERR_REQUIRE_ESM while this
// module is still loading, so every request dies as FUNCTION_INVOCATION_FAILED
// before the handler runs. A dynamic import() is legal from that CJS output.
// process.cwd() is /var/task on Vercel and the repo root locally.
const dataDir = path.join(process.cwd(), "apps/site/calculator/data");

function readJson(name) {
  return JSON.parse(fs.readFileSync(path.join(dataDir, name), "utf8"));
}

const dataPackLabel = (version) => [version.label, version.regulation, version.excelVersion].filter(Boolean).join(" · ").slice(0, 200);

let cached = null;

export async function getCalculatorLookup() {
  if (cached) return cached;
  const { createCalculator } = await import("../../apps/site/calculator/engine.mjs");
  const { publishedQuarterPrices } = await import("../../apps/site/calculator/certificate-prices.mjs");
  const benchmarksByRoute = readJson("benchmarks-by-route.json");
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
    countries: Object.keys(defaultValues),
    dataPack: `${dataPackLabel(readJson("data-version.json"))} · CBAM 基准（EU）2025/2620`,
    getBenchmarks: (cnCode) => (Object.hasOwn(benchmarksByRoute.values, cnCode) ? benchmarksByRoute.values[cnCode] : null),
    cbamFactor: (year) => parameters.cbamFactors[String(year)] ?? null,
    cscf: parameters.cscf,
    certificatePrices: publishedQuarterPrices(parameters),
    getDefaultEmission: calculator.getDefaultEmission,
    getPrecursorBenchmark: calculator.getPrecursorBenchmark,
    getCnCodeInfo: calculator.getCnCodeInfo,
  };
  return cached;
}
