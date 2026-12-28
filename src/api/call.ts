// Copyright (c) 2026 OpenBKN. All rights reserved.
// Licensed under the Apache License, Version 2.0. See the LICENSE file in the project root.

/**
 * Raw API passthrough — the `call`/`curl` escape hatch. Builds a request with
 * auth headers injected and returns the raw response (status + body), WITHOUT
 * throwing on non-2xx (the caller decides). Pure helpers are unit-tested.
 */
import { readFileSync } from "node:fs";
import type { RequestContext } from "../types.js";
import { authFetch } from "./auth-fetch.js";
import { professionalCallHint } from "./edition.js";
import { buildHeaders } from "./headers.js";
import { tlsFetch } from "./tls.js";
import { ensureCompatible } from "./version-check.js";

export interface RawCallOptions {
  method?: string;
  /** Extra headers as raw "Name: value" strings. */
  header?: string[];
  /** Raw request body (string). Mutually exclusive with `form`. */
  data?: string;
  /** Multipart fields: "key=value" or "key=@/path/to/file". */
  form?: string[];
  verbose?: boolean;
  timeoutMs?: number;
}

export interface RawCallResult {
  status: number;
  statusText: string;
  body: string;
  /** Set on a 404 for a Professional route of a Community platform. */
  hint?: string;
}

/** Parse a single `Name: value` header string. Returns null if malformed. */
export function parseHeader(raw: string): [string, string] | null {
  const idx = raw.indexOf(":");
  if (idx <= 0) return null;
  return [raw.slice(0, idx).trim(), raw.slice(idx + 1).trim()];
}

/** Parse a `-F key=value` / `key=@file` field into [key, value, isFile]. */
export function parseFormField(raw: string): [string, string, boolean] {
  const idx = raw.indexOf("=");
  if (idx < 0) throw new Error(`Invalid form field (expected key=value): ${raw}`);
  const key = raw.slice(0, idx);
  const value = raw.slice(idx + 1);
  if (value.startsWith("@")) return [key, value.slice(1), true];
  return [key, value, false];
}

function resolveUrl(ctx: RequestContext, path: string): string {
  return path.startsWith("http") ? path : `${ctx.baseUrl}${path.startsWith("/") ? "" : "/"}${path}`;
}

export async function rawCall(
  ctx: RequestContext,
  path: string,
  opts: RawCallOptions = {},
): Promise<RawCallResult> {
  const url = resolveUrl(ctx, path);
  await ensureCompatible(ctx, new URL(url));
  const extra: Record<string, string> = {};
  for (const h of opts.header ?? []) {
    const parsed = parseHeader(h);
    if (parsed) extra[parsed[0].toLowerCase()] = parsed[1];
  }

  let body: string | FormData | undefined;
  if (opts.form && opts.form.length > 0) {
    const fd = new FormData();
    for (const field of opts.form) {
      const [key, value, isFile] = parseFormField(field);
      if (isFile) fd.append(key, new Blob([readFileSync(value)]), value.split("/").pop());
      else fd.append(key, value);
    }
    body = fd; // fetch sets the multipart content-type + boundary
  } else if (opts.data !== undefined) {
    body = opts.data;
    if (!extra["content-type"]) extra["content-type"] = "application/json";
  }

  const method = opts.method ?? (body !== undefined ? "POST" : "GET");
  // Headers carry the bearer token, so rebuild them after a refresh swaps it.
  const headersFor = () => buildHeaders(ctx, extra);

  if (opts.verbose) process.stderr.write(`> ${method} ${url}\n`);

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), opts.timeoutMs ?? 30_000);
  try {
    // On a 401 with stored credentials, authFetch refreshes the token once and
    // retries — matches the SDK request path so `call`/`curl` self-heals on an
    // expired token instead of surfacing "token is invalid".
    const res = await authFetch(ctx, () =>
      tlsFetch(
        ctx,
        url,
        {
          method,
          headers: headersFor(),
          body,
          signal: controller.signal,
        },
        opts.timeoutMs,
      ),
    );
    const text = await res.text();
    const hint = res.ok
      ? undefined
      : await professionalCallHint(
          ctx,
          new URL(url).pathname,
          res.status,
          method,
          text,
          res.headers.get("content-type") ?? "",
        );
    return {
      status: res.status,
      statusText: res.statusText,
      body: text,
      ...(hint ? { hint } : {}),
    };
  } finally {
    clearTimeout(timer);
  }
}
