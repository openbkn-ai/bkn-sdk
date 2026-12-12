// Copyright (c) 2026 OpenBKN. All rights reserved.
// Licensed under the Apache License, Version 2.0. See the LICENSE file in the project root.

import type { RequestContext } from "../types.js";

/**
 * What the session caches tell callers apart by: the bearer token, so two
 * identities never share a managed session or an MCP transport session.
 *
 * A client that sends no token — its own `fetch` authenticates — has nothing
 * to tell it from any other such client, so it stands in its `callerKey`. The
 * NUL keeps that from ever equalling a token.
 */
export function callerOf(ctx: RequestContext): string {
  return ctx.token || `\0caller\0${ctx.callerKey ?? ""}`;
}
