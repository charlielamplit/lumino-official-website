#!/usr/bin/env node
/**
 * Local static + serverless API preview for the Lumino site.
 *
 * Usage:
 *   node scripts/local-site-server.mjs [port]
 */
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import zlib from "node:zlib";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const port = Number(process.argv[2] || process.env.PORT || 4174);
const serverGeneration = Math.random().toString(36).slice(2);
const localDemoReset = process.env.LOCAL_DEMO_RESET_ENABLED === "1" && port === 4180;
const require = createRequire(import.meta.url);
let resetRequested = false;

async function handleLocalDemoReset(request, response, pathname) {
  if (!localDemoReset || request.headers.host !== `127.0.0.1:${port}`
    || request.socket.remoteAddress !== "127.0.0.1") {
    response.status(404).json({ error: "not_found" });
    return;
  }
  if (pathname === "/api/local-demo-reset/ready" && request.method === "GET") {
    response.json({ ready: true, generation: serverGeneration });
    return;
  }
  if (pathname !== "/api/local-demo-reset" || request.method !== "POST"
    || request.headers.origin !== `http://127.0.0.1:${port}`) {
    response.status(403).json({ error: "local_only" });
    return;
  }
  const token = String(request.headers.authorization || "").match(/^Bearer (\S+)$/)?.[1];
  const db = require("../packages/platform/db/index.js");
  const actor = token ? await db.resolveSession(token) : null;
  if (!actor?.roles?.includes("admin")) {
    response.status(actor ? 403 : 401).json({ error: "admin_required" });
    return;
  }
  if (resetRequested) {
    response.status(409).json({ error: "reset_in_progress" });
    return;
  }
  const kit = process.env.LOCAL_DEMO_KIT;
  if (!kit || !fs.existsSync(path.join(kit, "start.sh"))) {
    response.status(503).json({ error: "reset_unavailable" });
    return;
  }
  resetRequested = true;
  response.status(202).json({ resetting: true, generation: serverGeneration });
  setTimeout(() => {
    try {
      const log = fs.openSync(path.join(kit, "run", "logs", "reset.log"), "a");
      const child = spawn("/bin/zsh", [path.join(kit, "start.sh")], {
        cwd: kit, detached: true, stdio: ["ignore", log, log],
      });
      child.on("error", (error) => console.error("[local-demo-reset]", error));
      child.unref();
      fs.closeSync(log);
    } catch (error) {
      console.error("[local-demo-reset]", error);
    }
  }, 100);
}

function loadEnvFile(filePath) {
  if (!fs.existsSync(filePath)) return;
  for (const rawLine of fs.readFileSync(filePath, "utf8").split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const separator = line.indexOf("=");
    if (separator < 1) continue;
    const key = line.slice(0, separator).trim();
    let value = line.slice(separator + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    if (process.env[key] === undefined) process.env[key] = value;
  }
}

loadEnvFile(path.join(root, ".env"));
process.env.PORTAL_INTAKE_DATA_DIR ||= path.join(root, ".local-data", "portal-intake");

if (!process.env.RELEASE_SHA) {
  const releaseFile = path.join(root, ".release-sha");
  if (fs.existsSync(releaseFile)) process.env.RELEASE_SHA = fs.readFileSync(releaseFile, "utf8").trim();
}

const mimeTypes = {
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".ico": "image/x-icon",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".webp": "image/webp",
  ".woff2": "font/woff2",
};

const apiRoutes = {
  "/api/advisor": "api/advisor.js",
  "/api/advisor-config": "api/advisor-config.js",
  "/api/advisor-metrics": "api/advisor-metrics.js",
  "/api/advisor-ping": "api/advisor-ping.js",
  "/api/knowledge": "api/knowledge.js",
  "/api/leads": "api/leads.js",
  "/api/precursors": "api/precursors.js",
  "/api/release": "api/release.js",
  "/api/staff-login": "api/staff-login.js",
  "/api/portal-login": "api/portal-login.js",
  "/api/portal-workspace": "api/portal-workspace.js",
  "/api/portal-evidence": "api/portal-evidence.js",
  "/api/portal-intake-extract": "api/_lib/portal-intake-local.js",
  "/api/portal-intake-record": "api/_lib/portal-intake-record-local.js",
};

const vercelConfig = JSON.parse(fs.readFileSync(path.join(root, "vercel.json"), "utf8"));
const rewrites = (vercelConfig.rewrites || []).map(({ source, destination }) => {
  const parameters = [];
  const pattern = source.split("/").map((segment) => {
    if (!segment.startsWith(":")) return segment.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const catchAll = segment.endsWith("*");
    parameters.push(segment.slice(1, catchAll ? -1 : undefined));
    return catchAll ? "(.*)" : "([^/]+)";
  }).join("/");
  return { destination, parameters, regex: new RegExp(`^${pattern}$`) };
});

function applyRewrite(urlPath) {
  for (const rewrite of rewrites) {
    const match = urlPath.match(rewrite.regex);
    if (!match) continue;
    let destination = rewrite.destination;
    rewrite.parameters.forEach((name, index) => {
      destination = destination.replace(`:${name}*`, match[index + 1] || "");
      destination = destination.replace(`:${name}`, match[index + 1] || "");
    });
    return destination.split("?")[0];
  }
  return urlPath;
}

function wrapResponse(response) {
  response.status = (code) => {
    response.statusCode = Number(code) || 200;
    return response;
  };
  response.json = (body) => {
    if (!response.getHeader("Content-Type")) {
      response.setHeader("Content-Type", "application/json; charset=utf-8");
    }
    response.end(JSON.stringify(body));
    return response;
  };
}

async function readBody(request, maxBytes = Infinity) {
  const chunks = [];
  let total = 0;
  for await (const chunk of request) {
    total += chunk.length;
    if (total > maxBytes) throw Object.assign(new Error("request_too_large"), { statusCode: 413 });
    chunks.push(chunk);
  }
  if (!chunks.length) return undefined;
  const raw = Buffer.concat(chunks).toString("utf8");
  if (!String(request.headers["content-type"] || "").includes("application/json")) return raw;
  try {
    return JSON.parse(raw);
  } catch {
    return raw;
  }
}

async function loadHandler(relativePath) {
  const fileUrl = pathToFileURL(path.join(root, relativePath));
  const module = await import(`${fileUrl.href}?preview=${Date.now()}`);
  return module.default;
}

function resolvePublicFile(urlPath) {
  let decoded;
  try {
    decoded = decodeURIComponent(urlPath.split("?")[0]);
  } catch {
    return null;
  }
  if (decoded.includes("\0")) return null;
  const relativePath = decoded.replace(/^\/+/, "") || "index.html";
  if (relativePath.split(/[\\/]/).some((segment) => segment.startsWith("."))) return null;
  const filePath = path.resolve(root, relativePath);
  if (filePath !== root && !filePath.startsWith(`${root}${path.sep}`)) return null;
  return filePath;
}

function serveStatic(request, response, urlPath) {
  let filePath = resolvePublicFile(applyRewrite(urlPath));
  if (!filePath) {
    response.writeHead(403).end("Forbidden");
    return;
  }
  if (fs.existsSync(filePath) && fs.statSync(filePath).isDirectory()) {
    filePath = path.join(filePath, "index.html");
  }
  if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
    response.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" }).end("Not found");
    return;
  }
  const extension = path.extname(filePath).toLowerCase();
  const headers = {
    "Cache-Control": "no-store",
    "Content-Type": mimeTypes[extension] || "application/octet-stream",
  };
  if (!COMPRESSIBLE.has(extension)) {
    response.writeHead(200, headers);
    fs.createReadStream(filePath).pipe(response);
    return;
  }
  headers.Vary = "Accept-Encoding";
  if (!acceptsGzip(request.headers["accept-encoding"])) {
    response.writeHead(200, headers);
    fs.createReadStream(filePath).pipe(response);
    return;
  }
  const body = gzipped(filePath);
  response.writeHead(200, { ...headers, "Content-Encoding": "gzip", "Content-Length": body.length });
  response.end(body);
}

// Text files are sent gzipped: the calculator's default-value table is 2 MB as JSON and
// about 0.1 MB gzipped. Results are kept per file version, so each is compressed once.
const COMPRESSIBLE = new Set([".css", ".html", ".js", ".json", ".mjs", ".svg"]);
const gzipCache = new Map();

function acceptsGzip(header) {
  return String(header || "").split(",").some((part) => {
    const [name, ...params] = part.trim().toLowerCase().split(";");
    const q = params.map((item) => item.trim()).find((item) => item.startsWith("q="));
    return (name === "gzip" || name === "*") && !(q && Number(q.slice(2)) === 0);
  });
}

function gzipped(filePath) {
  const stat = fs.statSync(filePath);
  const version = `${stat.size}:${stat.mtimeMs}`;
  const cached = gzipCache.get(filePath);
  if (cached?.version === version) return cached.body;
  const body = zlib.gzipSync(fs.readFileSync(filePath), { level: 9 });
  gzipCache.set(filePath, { version, body });
  return body;
}

const server = http.createServer(async (request, response) => {
  wrapResponse(response);
  const url = new URL(request.url || "/", `http://${request.headers.host || `127.0.0.1:${port}`}`);
  try {
    if (url.pathname === "/api/local-demo-reset" || url.pathname === "/api/local-demo-reset/ready") {
      await handleLocalDemoReset(request, response, url.pathname);
      return;
    }
    const apiFile = apiRoutes[url.pathname];
    if (apiFile) {
      if (url.pathname.startsWith("/api/portal-intake-") && (
        request.headers.host !== `127.0.0.1:${port}`
        || (request.headers.origin && request.headers.origin !== `http://127.0.0.1:${port}`)
      )) {
        response.status(403).json({ error: "local_only" });
        return;
      }
      if (url.pathname.startsWith("/api/portal-intake-")) request.localPreview = true;
      const handler = await loadHandler(apiFile);
      request.query = Object.fromEntries(url.searchParams.entries());
      request.body = ["PATCH", "POST", "PUT"].includes(String(request.method || "").toUpperCase())
        ? await readBody(request, url.pathname === "/api/portal-intake-record" ? 42 * 1024 * 1024 : url.pathname === "/api/portal-evidence" ? 4.5 * 1024 * 1024 : url.pathname === "/api/portal-intake-extract" ? 3 * 1024 * 1024 : Infinity)
        : undefined;
      await handler(request, response);
      return;
    }
    serveStatic(request, response, url.pathname);
  } catch (error) {
    console.error("[local-site-server]", error);
    if (!response.headersSent) {
      response.statusCode = error.statusCode || 500;
      response.setHeader("Content-Type", "application/json; charset=utf-8");
    }
    if (!response.writableEnded) {
      response.end(JSON.stringify({ error: error.statusCode === 413 ? "request_too_large" : "local_server_error" }));
    }
  }
});

server.listen(port, "127.0.0.1", () => {
  console.log(`Lumino local preview: http://127.0.0.1:${port}/site`);
  console.log(`Calculator:           http://127.0.0.1:${port}/calculator/`);
  console.log(`Portal:               http://127.0.0.1:${port}/portal/`);
  console.log(`Advisor API:          http://127.0.0.1:${port}/api/advisor`);
});
