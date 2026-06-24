import fs from "node:fs";
import path from "node:path";

const mimeTypes = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".svg": "image/svg+xml",
};

export async function readJson(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  if (!chunks.length) return {};
  const raw = Buffer.concat(chunks).toString("utf8");
  return raw ? JSON.parse(raw) : {};
}

export function sendJson(res, payload, status = 200) {
  const body = Buffer.from(JSON.stringify(payload, null, 2));
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": body.length,
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Headers": "Content-Type",
  });
  res.end(body);
}

export function sendError(res, error, status = 400) {
  sendJson(res, { error: error.name || "Error", message: error.message || String(error) }, status);
}

export function sendStatic(res, frontendDir, urlPath) {
  const target = urlPath === "/" ? path.join(frontendDir, "index.html") : path.resolve(frontendDir, urlPath.slice(1));
  if (!target.startsWith(path.resolve(frontendDir))) {
    sendJson(res, { error: "invalid_path" }, 400);
    return;
  }
  if (!fs.existsSync(target) || !fs.statSync(target).isFile()) {
    sendJson(res, { error: "not_found" }, 404);
    return;
  }
  const body = fs.readFileSync(target);
  const type = mimeTypes[path.extname(target)] || "application/octet-stream";
  res.writeHead(200, { "Content-Type": type, "Content-Length": body.length });
  res.end(body);
}

export function sseHeaders(res) {
  res.writeHead(200, {
    "Content-Type": "text/event-stream; charset=utf-8",
    "Cache-Control": "no-cache",
    Connection: "keep-alive",
    "Access-Control-Allow-Origin": "*",
  });
}

