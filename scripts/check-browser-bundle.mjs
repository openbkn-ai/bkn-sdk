#!/usr/bin/env node
// Copyright (c) 2026 OpenBKN. All rights reserved.
// Licensed under the Apache License, Version 2.0. See the LICENSE file in the project root.

/**
 * Fails the build if `dist/browser.js` is not a page-loadable file.
 *
 * A page loads it as is, so it may import nothing: one `node:` import, or a
 * dependency left external, and the browser refuses the whole module. Then it
 * makes one real call through the built file, over a stub `fetch`, because the
 * request path is where the browser shims are used (trace ids, the session
 * hash) and a shim that throws would fail every call, not just one method.
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const file = join(root, "dist/browser.js");
const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
const bundle = readFileSync(file, "utf8");

const leftovers = [
  ...bundle.matchAll(/^\s*(?:import|export)\b[^;]*?\bfrom\s*["']([^"']+)["']/gm),
  ...bundle.matchAll(/\bimport\(\s*["']([^"']+)["']\s*\)/g),
  ...bundle.matchAll(/\brequire\(\s*["']([^"']+)["']\s*\)/g),
].map((m) => m[1]);
if (leftovers.length > 0) {
  console.error(`dist/browser.js still imports: ${[...new Set(leftovers)].join(", ")}`);
  process.exit(1);
}

const seen = [];
const fetch = async (url, init) => {
  const headers = new Headers(init?.headers);
  seen.push({ url: String(url), authorization: headers.get("authorization") });
  const body = String(url).endsWith("/api/bkn-backend/v1/health")
    ? { ServerVersion: pkg.version }
    : { entries: [], total_count: 0 };
  return new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });
};

const { createClient } = await import(pathToFileURL(file).href);
const bkn = createClient({ baseUrl: "https://bkn.example", fetch, token: () => "t-browser" });
await bkn.kn.list();

const paths = seen.map((s) => new URL(s.url).pathname);
if (paths[0] !== "/api/bkn-backend/v1/health" || paths.length !== 2) {
  console.error(`dist/browser.js: unexpected requests ${JSON.stringify(paths)}`);
  process.exit(1);
}
if (seen.some((s) => s.authorization !== "Bearer t-browser")) {
  console.error("dist/browser.js: a request went out without the token from the getter");
  process.exit(1);
}
console.log("dist/browser.js: self-contained; one call through a stub fetch succeeded.");
