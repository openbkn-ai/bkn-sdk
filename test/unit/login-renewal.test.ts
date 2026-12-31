// Copyright (c) 2026 OpenBKN. All rights reserved.
// Licensed under the Apache License, Version 2.0. See the LICENSE file in the project root.

import { existsSync, readdirSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { request } from "../../src/api/http.js";
import { resolveContext } from "../../src/config/resolve.js";
import {
  activeUserId,
  configDir,
  readToken,
  setActiveUser,
  withLoginLock,
} from "../../src/config/store.js";
import * as auth from "../../src/resources/auth.js";

const BASE = "https://demo.example.com";

function jwt(claims: Record<string, unknown>): string {
  const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
  return `${b64({ alg: "RS256" })}.${b64(claims)}.sig`;
}
const accessToken = (n: number, exp: number) => jwt({ sub: "u-1", n, exp });

/**
 * A platform that rotates refresh tokens and, like Hydra, ends the whole login when a spent one
 * comes back.
 */
function platform() {
  const state = { spent: 0, revoked: false, exchanges: 0 };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string | URL, init?: RequestInit) => {
      if (String(url).endsWith("/oauth2/token")) {
        state.exchanges += 1;
        const sent = new URLSearchParams(String(init?.body)).get("refresh_token");
        const valid = !state.revoked && sent === `RT-${state.spent}`;
        if (valid) state.spent += 1;
        else state.revoked = true;
        const n = state.spent;
        await new Promise((r) => setTimeout(r, 30));
        return valid
          ? new Response(
              JSON.stringify({
                access_token: accessToken(n, 9_999_999_999),
                refresh_token: `RT-${n}`,
              }),
              { status: 200 },
            )
          : new Response('{"error":"token_inactive"}', { status: 400 });
      }
      const bearer = String((init?.headers as Record<string, string>).authorization);
      return !state.revoked && bearer === `Bearer ${accessToken(state.spent, 9_999_999_999)}`
        ? new Response('{"ok":true}', { status: 200 })
        : new Response('{"error":"token expired"}', { status: 401 });
    }),
  );
  return state;
}

/** Each command resolves its own context, which is all that separate processes share: the store. */
const command = () => resolveContext({ baseUrl: BASE });
const userDir = () =>
  join(configDir(), "platforms", Buffer.from(BASE).toString("base64url"), "users", "u-1");

describe("renewing one login from several commands", () => {
  beforeEach(() => {
    vi.stubEnv("BKN_SKIP_VERSION_CHECK", "1");
    auth.attachToken(BASE, accessToken(0, 1), { refreshToken: "RT-0" });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("renews once and keeps the login when commands run at the same time", async () => {
    const p = platform();
    const answers = await Promise.all(
      [command(), command(), command()].map((ctx) => request(ctx, "/api/x")),
    );
    expect(answers).toEqual([{ ok: true }, { ok: true }, { ok: true }]);
    expect(p).toMatchObject({ exchanges: 1, revoked: false });
    expect(readToken(BASE)?.refreshToken).toBe("RT-1");
  });

  it("shares the renewal with `auth token`", async () => {
    const p = platform();
    const [answer, token] = await Promise.all([
      request(command(), "/api/x"),
      auth.currentTokenFresh(),
    ]);
    expect(answer).toEqual({ ok: true });
    expect(token).toBe(accessToken(1, 9_999_999_999));
    expect(p).toMatchObject({ exchanges: 1, revoked: false });
  });

  it("uses the refresh token saved last, not the one a long command started with", async () => {
    const p = platform();
    const long = command();
    // Two other commands renewed meanwhile, and the last access token has expired too.
    p.spent = 2;
    auth.attachToken(BASE, accessToken(2, 2), { refreshToken: "RT-2" });
    await expect(request(long, "/api/x")).resolves.toEqual({ ok: true });
    expect(p).toMatchObject({ exchanges: 1, revoked: false });
    expect(readToken(BASE)?.refreshToken).toBe("RT-3");
  });

  it("is not held up by a lock that a killed command left behind", async () => {
    platform();
    const lock = join(userDir(), "renew.lock");
    writeFileSync(lock, "");
    const old = Date.now() / 1000 - 3600;
    utimesSync(lock, old, old);
    await expect(request(command(), "/api/x")).resolves.toEqual({ ok: true });
    expect(existsSync(lock)).toBe(false);
  });

  it("keeps the lock of a slow renewal that is still running", async () => {
    vi.useFakeTimers({ now: Date.now() });
    const order: string[] = [];
    const hold = (name: string, ms: number) =>
      withLoginLock(BASE, "u-1", async () => {
        order.push(`${name} starts`);
        await new Promise((r) => setTimeout(r, ms));
        order.push(`${name} ends`);
      });
    const both = Promise.all([hold("slow", 20_000), hold("next", 10)]);
    await vi.advanceTimersByTimeAsync(21_000);
    await both;
    expect(order).toEqual(["slow starts", "slow ends", "next starts", "next ends"]);
  });

  it("leaves the active user alone when it changed while a command ran", async () => {
    platform();
    const long = command();
    setActiveUser(BASE, "u-2");
    await expect(request(long, "/api/x")).resolves.toEqual({ ok: true });
    expect(activeUserId(BASE)).toBe("u-2");
    expect(readToken(BASE, "u-1")?.refreshToken).toBe("RT-1");
  });

  it("leaves no lock behind when the platform refuses the renewal", async () => {
    const p = platform();
    p.revoked = true;
    await expect(request(command(), "/api/x")).rejects.toMatchObject({ status: 401 });
    expect(readdirSync(userDir())).toEqual(["token.json"]);
  });
});
