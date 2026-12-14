#!/usr/bin/env node
"use strict";

// Zero-dependency local development server for the AITAM chatbot.
//
//   node scripts/dev_server.js [--port 8888]
//
// Serves public/ and routes
//   POST /.netlify/functions/chat
//   POST /.netlify/functions/feedback
// to their Netlify handlers with a Netlify-like event object.

const http = require("http");
const fs = require("fs");
const fsp = fs.promises;
const path = require("path");
const { URL } = require("url");

const REPO_ROOT = path.resolve(__dirname, "..");
const PUBLIC_DIR = path.join(REPO_ROOT, "public");
const HOST = process.env.HOST || "127.0.0.1";
const MAX_BODY_BYTES = 8 * 1024 * 1024; // chat photo uploads can be up to 6 MB

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".htm": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".xml": "application/xml; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".avif": "image/avif",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".otf": "font/otf",
  ".pdf": "application/pdf",
  ".wasm": "application/wasm",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
};

function parseArgs(argv) {
  const args = { port: Number(process.env.PORT) || 8888 };
  for (let i = 2; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--port" || arg === "-p") {
      args.port = Number(argv[++i]);
    } else if (arg.startsWith("--port=")) {
      args.port = Number(arg.slice("--port=".length));
    } else if (arg === "--host") {
      args.host = argv[++i];
    } else if (arg.startsWith("--host=")) {
      args.host = arg.slice("--host=".length);
    }
  }
  if (!Number.isInteger(args.port) || args.port < 1 || args.port > 65535) {
    console.error(`Invalid port: ${args.port}. Use --port <1-65535>.`);
    process.exit(1);
  }
  return args;
}

const args = parseArgs(process.argv);
const LISTEN_HOST = args.host || HOST;

function securityHeaders(extra = {}) {
  return {
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "strict-origin-when-cross-origin",
    "X-Frame-Options": "SAMEORIGIN",
    ...extra,
  };
}

function sendJson(res, statusCode, body) {
  if (res.writableEnded) return;
  const payload = JSON.stringify(body);
  res.writeHead(
    statusCode,
    securityHeaders({
      "Content-Type": "application/json; charset=utf-8",
      "Content-Length": Buffer.byteLength(payload),
      "Cache-Control": "no-store",
    })
  );
  res.end(payload);
}

function sendError(res, statusCode, message) {
  sendJson(res, statusCode, { error: message });
}

function readRequestBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let tooLarge = false;
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        tooLarge = true;
        return; // keep draining, then answer with a clean 413
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (tooLarge) {
        reject(Object.assign(new Error("Request body too large"), { statusCode: 413 }));
        return;
      }
      resolve(Buffer.concat(chunks).toString("utf8"));
    });
    req.on("error", reject);
  });
}

const handlerCache = new Map();

function loadHandler(functionName) {
  if (handlerCache.has(functionName)) return handlerCache.get(functionName);
  const file = path.join(REPO_ROOT, "netlify", "functions", `${functionName}.js`);
  if (!fs.existsSync(file)) {
    const err = new Error(`Unknown function: ${functionName}`);
    err.statusCode = 404;
    throw err;
  }
  const mod = require(file);
  if (!mod || typeof mod.handler !== "function") {
    throw new Error(`netlify/functions/${functionName}.js does not export handler`);
  }
  handlerCache.set(functionName, mod.handler);
  return mod.handler;
}

function safeFunctionName(pathname) {
  const match = pathname.match(/^\/\.netlify\/functions\/([a-zA-Z0-9_-]+)\/?$/);
  return match ? match[1] : null;
}

async function handleFunction(req, res, pathname, searchParams) {
  const functionName = safeFunctionName(pathname);
  if (!functionName) {
    sendError(res, 404, "Function not found");
    return;
  }

  let body = "";
  try {
    body = await readRequestBody(req);
  } catch (err) {
    if (err && err.statusCode === 413) {
      // Drain whatever is left so the connection can close cleanly.
      req.resume();
      sendError(res, 413, "Request body too large");
      return;
    }
    sendError(res, 400, "Could not read request body");
    return;
  }

  let result;
  try {
    const handler = loadHandler(functionName);
    const queryStringParameters = {};
    for (const [key, value] of searchParams.entries()) queryStringParameters[key] = value;

    const event = {
      httpMethod: req.method,
      headers: req.headers,
      body,
      rawUrl: req.url,
      rawQuery: searchParams.toString(),
      path: pathname,
      queryStringParameters:
        Object.keys(queryStringParameters).length > 0 ? queryStringParameters : null,
      isBase64Encoded: false,
    };
    result = await handler(event);
  } catch (err) {
    const message = err && err.message ? err.message : "Unknown function error";
    const statusCode = err && err.statusCode === 404 ? 404 : 500;
    // Keep the local terminal usable without leaking credentials.
    const safe = message.replace(/AQ\.[A-Za-z0-9_-]+/g, "[REDACTED]").split(/\r?\n/)[0].slice(0, 500);
    console.error(`[${functionName}] ${safe}`);
    if (statusCode === 404) {
      sendError(res, 404, `Function not found: ${functionName}`);
      return;
    }
    sendError(
      res,
      500,
      `Function ${functionName} failed: ${safe}. Check that dependencies are installed (npm install).`
    );
    return;
  }

  if (!result || typeof result !== "object") {
    sendError(res, 500, `Function ${functionName} returned an invalid response`);
    return;
  }

  const statusCode = Number(result.statusCode) || 200;
  const headers = securityHeaders({ "Cache-Control": "no-store", ...(result.headers || {}) });
  const responseBody = result.body == null ? "" : String(result.body);
  if (!headers["Content-Length"] && statusCode !== 204 && statusCode !== 304) {
    headers["Content-Length"] = Buffer.byteLength(responseBody);
  }
  res.writeHead(statusCode, headers);
  if (req.method === "HEAD" || statusCode === 204 || statusCode === 304) {
    res.end();
  } else {
    res.end(responseBody);
  }
}

function resolveStaticPath(pathname) {
  let decoded;
  try {
    decoded = decodeURIComponent(pathname);
  } catch (_) {
    return null;
  }
  if (decoded.includes("\0")) return null;
  let relative = decoded.replace(/^\/+/, "");
  if (!relative || decoded.endsWith("/")) relative = path.join(relative, "index.html");

  const resolved = path.resolve(PUBLIC_DIR, relative);
  const rel = path.relative(PUBLIC_DIR, resolved);
  if (rel.startsWith("..") || path.isAbsolute(rel)) return null;
  return resolved;
}

async function serveStatic(req, res, pathname) {
  if (req.method !== "GET" && req.method !== "HEAD") {
    sendError(res, 405, "Method not allowed");
    return;
  }

  const filePath = resolveStaticPath(pathname);
  if (!filePath) {
    sendError(res, 400, "Invalid path");
    return;
  }

  let stat;
  try {
    stat = await fsp.stat(filePath);
  } catch (_) {
    sendError(res, 404, "Not found");
    return;
  }
  if (stat.isDirectory()) {
    try {
      const indexPath = path.join(filePath, "index.html");
      stat = await fsp.stat(indexPath);
      if (!stat.isFile()) throw new Error("not a file");
      return sendFile(req, res, indexPath, stat);
    } catch (_) {
      sendError(res, 404, "Not found");
      return;
    }
  }
  if (!stat.isFile()) {
    sendError(res, 404, "Not found");
    return;
  }
  return sendFile(req, res, filePath, stat);
}

async function sendFile(req, res, filePath, stat) {
  let data;
  try {
    data = await fsp.readFile(filePath);
  } catch (_) {
    sendError(res, 500, "Could not read file");
    return;
  }
  const ext = path.extname(filePath).toLowerCase();
  const type = MIME[ext] || "application/octet-stream";
  res.writeHead(
    200,
    securityHeaders({
      "Content-Type": type,
      "Content-Length": stat.size,
      "Cache-Control": "no-cache",
    })
  );
  if (req.method === "HEAD") res.end();
  else res.end(data);
}

const server = http.createServer(async (req, res) => {
  try {
    let url;
    try {
      url = new URL(req.url || "/", `http://${req.headers.host || "127.0.0.1"}`);
    } catch (_) {
      sendError(res, 400, "Bad request URL");
      return;
    }

    if (url.pathname === "/.netlify/functions" || url.pathname.startsWith("/.netlify/functions/")) {
      await handleFunction(req, res, url.pathname, url.searchParams);
      return;
    }
    await serveStatic(req, res, url.pathname);
  } catch (err) {
    console.error("Request error:", err && err.message ? err.message : err);
    if (!res.headersSent) sendError(res, 500, "Internal server error");
    else if (!res.writableEnded) res.end();
  }
});

server.on("clientError", (err, socket) => {
  if (socket.writable) socket.end("HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n");
});

server.on("error", (err) => {
  if (err && err.code === "EADDRINUSE") {
    console.error(`Port ${args.port} is already in use. Choose another with --port.`);
  } else {
    console.error("Server error:", err && err.message ? err.message : err);
  }
  process.exitCode = 1;
});

server.listen(args.port, LISTEN_HOST, () => {
  console.log(`AITAM chatbot dev server: http://${LISTEN_HOST}:${args.port}`);
  console.log(`Serving static files from: ${PUBLIC_DIR}`);
  console.log(`Chat API: http://${LISTEN_HOST}:${args.port}/.netlify/functions/chat`);
});
