// Copyright (c) 2026 OpenBKN. All rights reserved.
// Licensed under the Apache License, Version 2.0. See the LICENSE file in the project root.

import type { RequestContext } from "../types.js";
import { InputError } from "../utils/errors.js";
import { parseBigIntJSON } from "../utils/json-bigint.js";
import { type RequestInitEx, request } from "./http.js";

const BASE = "/api/bkn-project/v1/construction";

export function projectSegment(value: string | number | bigint): string {
  const text = String(value);
  if (!text.trim() || text === "." || text === "..") {
    throw new InputError("A valid identifier is required.");
  }
  if (typeof value === "number" && !Number.isSafeInteger(value)) {
    throw new InputError(
      "Use a bigint or a decimal string for an identifier outside the safe integer range.",
    );
  }
  return encodeURIComponent(text);
}

export function constructionRequest<T>(
  ctx: RequestContext,
  path: string,
  options: RequestInitEx = {},
): Promise<T> {
  return request<T>(ctx, BASE + path, { ...options, responseParser: parseBigIntJSON });
}
