// Copyright (c) 2026 OpenBKN. All rights reserved.
// Licensed under the Apache License, Version 2.0. See the LICENSE file in the project root.

import { configureVersionCheck } from "../api/version-check.js";
import { renewSavedLogin } from "../auth/renew.js";
import { createTraceContext } from "../trace-context.js";
import type { ClientOptions, RefreshableTokens, RequestContext } from "../types.js";
import { baseUrlForDisplay, trimTrailingSlashes } from "../utils/base-url.js";
import { InputError } from "../utils/errors.js";
import {
  type TokenConfig,
  activePlatform,
  activeUserId,
  findUserId,
  readToken,
  usersOfPlatform,
} from "./store.js";

/**
 * Resolve a full RequestContext from explicit options → env → store.
 * Order: caller options win, then env vars, then the active platform/user
 * in `~/.bkn/`.
 */

/** Resolve `--user` to a user id, or explain what is saved instead. */
function resolveUserId(baseUrl: string, userOrName: string): string {
  const id = findUserId(baseUrl, userOrName);
  if (id) return id;
  const known = usersOfPlatform(baseUrl)
    .map((u) => u.username ?? u.userId)
    .join(", ");
  const displayBaseUrl = baseUrlForDisplay(baseUrl);
  throw new InputError(
    `No saved user '${userOrName}' on ${displayBaseUrl}. Saved: ${known || "(none)"}. See \`openbkn auth users ${displayBaseUrl}\`.`,
  );
}

/** The refresh wiring for an app's own tokens: `persist` hands the new set to the app. */
function appRefresh(opts: ClientOptions, tokens: RefreshableTokens): RequestContext["refresh"] {
  if (!tokens.refreshToken) return undefined;
  // The grant may omit a rotated refresh token; the app must still get a full set.
  let current = tokens.refreshToken;
  return {
    refreshToken: tokens.refreshToken,
    clientId: opts.clientId ?? "openbkn-sdk",
    ...(tokens.expiresAt ? { expiresAt: tokens.expiresAt } : {}),
    app: true,
    persist: (t: RefreshableTokens) => {
      const next = { ...t, refreshToken: t.refreshToken ?? current };
      current = next.refreshToken;
      opts.onTokenRefresh?.(next);
    },
  };
}

/** The refresh wiring for a saved login: a renewed token goes back into the store. */
function storedRefresh(
  baseUrl: string,
  userId: string,
  stored: TokenConfig,
  insecure: boolean,
): RequestContext["refresh"] {
  if (!stored.refreshToken) return undefined;
  return {
    refreshToken: stored.refreshToken,
    ...(stored.expiresAt ? { expiresAt: stored.expiresAt } : {}),
    renew: (used: string) => renewSavedLogin(baseUrl, userId, used, insecure),
  };
}

/**
 * A context from one saved login, whatever `BKN_TOKEN` or `BKN_USER` say:
 * what a client starts by itself later must not depend on a shell's variables.
 * Undefined when nobody of that id is signed in.
 */
export function savedContext(
  baseUrl: string,
  userId: string,
  opts: Pick<ClientOptions, "insecure" | "retry" | "onRetry"> = {},
): RequestContext | undefined {
  const stored = readToken(baseUrl, userId);
  if (!stored) return undefined;
  const insecure = opts.insecure || (stored.tlsInsecure ?? false);
  const refresh = storedRefresh(baseUrl, userId, stored, insecure);
  const ctx: RequestContext = {
    baseUrl,
    token: stored.accessToken,
    insecure,
    ...(refresh ? { refresh } : {}),
    ...(opts.retry === false ? { retry: false } : {}),
    ...(opts.onRetry ? { onRetry: opts.onRetry } : {}),
  };
  configureVersionCheck(ctx, "cli");
  return ctx;
}

export function resolveContext(opts: ClientOptions = {}): RequestContext {
  const baseUrl = opts.baseUrl ?? process.env.BKN_BASE_URL ?? activePlatform();
  if (!baseUrl) {
    throw new InputError(
      "No base URL. Pass --base-url, set BKN_BASE_URL, or run `openbkn auth login`.",
    );
  }
  const normalized = trimTrailingSlashes(baseUrl);

  if (opts.tokens && opts.token !== undefined) {
    throw new InputError("Pass either `token` or `tokens`, not both: only `tokens` can refresh.");
  }
  if (opts.tokens && !opts.tokens.accessToken) {
    throw new InputError("`tokens.accessToken` is empty.");
  }
  // An app's own tokens stand alone: neither BKN_TOKEN nor a stored login mixes in.
  const appTokens = opts.tokens;

  const user = appTokens ? undefined : (opts.user ?? process.env.BKN_USER);
  const userId = appTokens
    ? undefined
    : user
      ? resolveUserId(normalized, user)
      : activeUserId(normalized);
  const stored = userId ? readToken(normalized, userId) : undefined;
  const explicit = appTokens ? undefined : (opts.token ?? process.env.BKN_TOKEN);
  const token = appTokens?.accessToken ?? explicit ?? stored?.accessToken ?? "";
  if (!token) {
    throw new InputError("No access token. Set BKN_TOKEN or run `openbkn auth login`.");
  }

  // A `-k` login is remembered per platform so a self-signed host needn't
  // repeat it. This is safe now only because the opt-out rides a per-request
  // undici dispatcher (api/tls.ts): it skips verification for *this platform's*
  // requests, never by flipping the process-global TLS setting. So the blast
  // radius is this one self-signed host, not a library consumer's whole process.
  const insecure = opts.insecure ?? stored?.tlsInsecure ?? false;
  // Auto-refresh only for stored credentials with a refresh token (not --token/env).
  const refresh = appTokens
    ? appRefresh(opts, appTokens)
    : !explicit && userId && stored
      ? storedRefresh(normalized, userId, stored, insecure)
      : undefined;

  const ctx: RequestContext = {
    baseUrl: normalized,
    token,
    insecure,
    ...(!appTokens && opts.token === undefined && process.env.BKN_TOKEN
      ? { tokenFromEnv: true }
      : {}),
    // Correlation ids come from `opts.trace` only. The CLI reads its flags and
    // env vars in `commands/_shared.ts`; a library client must not inherit an
    // ambient interaction id it would then freeze for its whole lifetime.
    trace: createTraceContext(opts.trace),
    ...(refresh ? { refresh } : {}),
    ...(opts.rememberedConversationId
      ? { rememberedConversationId: opts.rememberedConversationId }
      : {}),
    ...(opts.onConversationOpened ? { onConversationOpened: opts.onConversationOpened } : {}),
    ...(opts.retry === false ? { retry: false } : {}),
    ...(opts.onRetry ? { onRetry: opts.onRetry } : {}),
    ...(opts.agentName ? { agentName: opts.agentName } : {}),
  };
  configureVersionCheck(ctx, opts.versionCheckMode ?? "memory");
  return ctx;
}
