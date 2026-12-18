// Copyright (c) 2026 OpenBKN. All rights reserved.
// Licensed under the Apache License, Version 2.0. See the LICENSE file in the project root.

/**
 * @openbkn/bkn-sdk/browser — the library entry for a web page.
 *
 * The same client as the Node entry, minus what a page cannot do: no stored
 * login, no environment variables, no local files. The caller says where the
 * platform is and how to reach it:
 *
 *   import { createClient } from "@openbkn/bkn-sdk/browser";
 *   const bkn = createClient({ token: () => session.accessToken });
 *   const page = await bkn.kn.list();
 *
 * A page that must not see the token at all (a component in a sandboxed frame)
 * passes a `fetch` that forwards each request to the page holding the session.
 *
 * Methods that write or read local files (`skills.download`, `kn.pull`, …)
 * throw when called here.
 */
import { randomUUID } from "node:crypto";
import { configureVersionCheck } from "./api/version-check.js";
import { type BknClient, clientForContext } from "./client.js";
import { createTraceContext } from "./trace-context.js";
import type { ClientOptions, RequestContext } from "./types.js";
import { trimTrailingSlashes } from "./utils/base-url.js";
import { InputError } from "./utils/errors.js";

export interface BrowserClientOptions
  extends Pick<
    ClientOptions,
    | "retry"
    | "onRetry"
    | "trace"
    | "rememberedConversationId"
    | "onConversationOpened"
    | "agentName"
  > {
  /** Platform origin. Defaults to the page's own origin. */
  baseUrl?: string;
  /**
   * The bearer token, or a function that returns the current one. The function
   * is read each time the client needs the token, so a session that renews
   * itself, or a different user signing in, needs no new client. Omit it when
   * `fetch` authenticates the request itself.
   */
  token?: string | (() => string | undefined);
  /**
   * Sends every request. Defaults to the page's `fetch`. Pass one to take the
   * requests over — to forward them from a sandboxed frame to its host, say.
   */
  fetch?: typeof fetch;
}

export function createClient(opts: BrowserClientOptions = {}): BknClient {
  // The Node typings this package builds with have no `location`.
  const page = (globalThis as { location?: { origin?: string } }).location;
  const baseUrl = opts.baseUrl ?? page?.origin;
  if (!baseUrl) throw new InputError("No base URL: pass `baseUrl`.");
  const send = opts.fetch ?? globalThis.fetch;
  if (typeof send !== "function") throw new InputError("No `fetch` here: pass `fetch`.");
  const { token } = opts;

  const ctx: RequestContext = {
    baseUrl: trimTrailingSlashes(baseUrl),
    token: typeof token === "string" ? token : "",
    // Not ours to decide: a page cannot turn certificate checks off.
    insecure: false,
    // Called bare, not as a method of `opts`: a browser's own `fetch` refuses
    // to run with any receiver but the window.
    fetch: (url, init) => send(url, init),
    // Without a token, nothing else tells this client's sessions from another
    // token-less client's on the same page.
    callerKey: randomUUID(),
    trace: createTraceContext(opts.trace),
    ...(opts.rememberedConversationId
      ? { rememberedConversationId: opts.rememberedConversationId }
      : {}),
    ...(opts.onConversationOpened ? { onConversationOpened: opts.onConversationOpened } : {}),
    ...(opts.retry === false ? { retry: false } : {}),
    ...(opts.onRetry ? { onRetry: opts.onRetry } : {}),
    ...(opts.agentName ? { agentName: opts.agentName } : {}),
  };
  if (typeof token === "function") {
    // Live, not copied: the headers and the session caches both read
    // `ctx.token`, and they must agree on who is calling right now. A copy
    // taken once would keep the first user's sessions for the next one.
    Object.defineProperty(ctx, "token", { get: () => current(token), enumerable: true });
  }
  configureVersionCheck(ctx, "memory");
  return clientForContext(ctx);
}

/**
 * The token a function returns now. Many auth libraries hand out tokens
 * through a promise; taken as a string, one would go out as
 * `Bearer [object Promise]` and every caller would share a session key.
 */
function current(token: () => string | undefined): string {
  const value: unknown = token();
  if (value === undefined || value === null) return "";
  if (typeof value !== "string") {
    throw new InputError(
      "The `token` function must return the token itself, not a promise: keep the current token in a variable and return that.",
    );
  }
  return value;
}

export type { BknClient } from "./client.js";
export type { RequestContext, TraceContextOptions } from "./types.js";
export type { RetryNotice, Transport } from "./api/tls.js";
export { VersionCompatibilityError } from "./api/version-check.js";
export { EditionRequiredError, EditionRequiredToolError } from "./api/edition.js";
export { ManagedToolError } from "./api/context-loader.js";
export { ModelStreamError } from "./api/model-chat.js";
export { DEFAULT_LIST_LIMIT, DEFAULT_QUERY_LIMIT } from "./types.js";
export {
  HttpError,
  InputError,
  NonJsonResponseError,
  ToolError,
  WaitTimeoutError,
} from "./utils/errors.js";
export {
  Decimal,
  parseBigIntJSON,
  parsePreciseJSON,
  stringifyBigIntJSON,
} from "./utils/json-bigint.js";

export type * from "./api/object-metric-definition.js";
export {
  getObjectMetricAuthoringSchema,
  getObjectMetricExample,
  type ObjectMetricKind,
  type ObjectMetricDraftInput,
} from "./api/object-metric-authoring.js";
