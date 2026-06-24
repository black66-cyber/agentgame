import { readJson, sendError } from "./http.js";

export class Router {
  constructor() {
    this.routes = [];
  }

  add(method, pattern, handler) {
    this.routes.push({ method, pattern, handler, parts: split(pattern) });
  }

  get(pattern, handler) {
    this.add("GET", pattern, handler);
  }

  post(pattern, handler) {
    this.add("POST", pattern, handler);
  }

  async handle(req, res) {
    const url = new URL(req.url, "http://localhost");
    if (req.method === "OPTIONS") {
      res.writeHead(204, {
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Allow-Methods": "GET, POST, HEAD, OPTIONS",
        "Access-Control-Allow-Headers": "Content-Type",
      });
      res.end();
      return true;
    }
    const method = req.method === "HEAD" ? "GET" : req.method;
    for (const route of this.routes) {
      const params = match(route, method, url.pathname);
      if (!params) continue;
      try {
        const body = ["POST", "PUT", "PATCH"].includes(method) ? await readJson(req) : {};
        await route.handler({ req, res, params, query: Object.fromEntries(url.searchParams), body });
      } catch (error) {
        sendError(res, error, error.message?.includes("not found") ? 404 : 400);
      }
      return true;
    }
    return false;
  }
}

function split(pattern) {
  return pattern.split("/").filter(Boolean);
}

function match(route, method, pathname) {
  if (route.method !== method) return null;
  const parts = split(pathname);
  if (parts.length !== route.parts.length) return null;
  const params = {};
  for (let index = 0; index < route.parts.length; index += 1) {
    const expected = route.parts[index];
    const actual = parts[index];
    if (expected.startsWith(":")) params[expected.slice(1)] = actual;
    else if (expected !== actual) return null;
  }
  return params;
}
