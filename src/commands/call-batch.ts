// Copyright (c) 2026 OpenBKN. All rights reserved.
// Licensed under the Apache License, Version 2.0. See the LICENSE file in the project root.

import { once } from "node:events";
import { createInterface } from "node:readline";
import { z } from "zod";
import { rawCall } from "../api/call.js";
import type { RequestContext } from "../types.js";
import { DryRunSignal } from "../utils/dry-run.js";
import { stringifyBigIntJSON } from "../utils/json-bigint.js";

const request = z
  .object({
    url: z.string().startsWith("/api/"),
    method: z.enum(["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"]).optional(),
    data: z.string().optional(),
  })
  .strict();

async function execute(ctx: RequestContext, line: string, timeoutMs?: number) {
  const parsed = request.safeParse(parseLine(line));
  if (!parsed.success) return { status: 0, error: "Invalid batch request" };
  const { url, method, data } = parsed.data;
  try {
    const { status, body } = await rawCall(ctx, url, { method, data, timeoutMs });
    return { status, body };
  } catch (err) {
    if (err instanceof DryRunSignal) return { status: 0, preview: err.request };
    const timeout = err instanceof Error && err.name === "AbortError";
    return { status: 0, error: timeout ? "Request timed out" : "Request failed" };
  }
}

function parseLine(line: string): unknown {
  try {
    return JSON.parse(line);
  } catch {
    return undefined;
  }
}

// Flush each result independently. A caller may need it to construct the next line.
export async function callBatch(
  ctx: RequestContext,
  timeoutMs?: number,
  input: NodeJS.ReadableStream = process.stdin,
  output: NodeJS.WritableStream = process.stdout,
) {
  let failed = false;
  for await (const line of createInterface({ input, crlfDelay: Number.POSITIVE_INFINITY })) {
    if (!line.trim()) continue;
    const result = await execute(ctx, line, timeoutMs);
    if ("error" in result || result.status >= 400) failed = true;
    if (!output.write(`${stringifyBigIntJSON(result)}\n`)) await once(output, "drain");
  }
  return failed;
}
