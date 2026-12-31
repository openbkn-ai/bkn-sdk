// Copyright (c) 2026 OpenBKN. All rights reserved.
// Licensed under the Apache License, Version 2.0. See the LICENSE file in the project root.

import { type TokenConfig, readToken, replaceToken, withLoginLock } from "../config/store.js";
import { EXPIRY_SKEW_MS, tokenExpiresAtMs } from "./jwt.js";
import { refreshAccessToken } from "./oauth.js";

/**
 * Renew the login saved for a user, in place of the access token `used`.
 *
 * Every process on this machine shares the saved login, and the platform ends
 * the whole login when a refresh token it has already exchanged comes back. So
 * one process renews at a time, always with the refresh token saved last, and
 * the ones that waited take over its result.
 */
export function renewSavedLogin(
  baseUrl: string,
  userId: string,
  used: string,
  insecure?: boolean,
): Promise<TokenConfig> {
  return withLoginLock(baseUrl, userId, async () => {
    const saved = readToken(baseUrl, userId);
    if (!saved?.refreshToken) throw new Error("no refresh token is saved for this login");
    const expiresAt = tokenExpiresAtMs(saved.accessToken, saved.expiresAt);
    const usable = expiresAt === undefined || expiresAt - Date.now() > EXPIRY_SKEW_MS;
    if (saved.accessToken !== used && usable) return saved;

    const t = await refreshAccessToken(baseUrl, saved.refreshToken, undefined, insecure);
    const renewed = {
      ...saved,
      accessToken: t.accessToken,
      refreshToken: t.refreshToken ?? saved.refreshToken,
      idToken: t.idToken ?? saved.idToken,
      // The old expiry belongs to the old token; keeping it would make every
      // later command renew again.
      expiresAt: t.expiresAt,
    };
    replaceToken(baseUrl, userId, renewed);
    return renewed;
  });
}
