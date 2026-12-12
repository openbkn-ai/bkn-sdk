// Copyright (c) 2026 OpenBKN. All rights reserved.
// Licensed under the Apache License, Version 2.0. See the LICENSE file in the project root.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import pkg from "../../package.json" with { type: "json" };
import { callTool } from "../../src/api/context-loader.js";
import { resetLifecycleCaches } from "../../src/api/lifecycle.js";
import { type RetryNotice, tlsFetch } from "../../src/api/tls.js";
import { createClient } from "../../src/browser.js";
import { InputError } from "../../src/utils/errors.js";

const HEALTH = "/api/bkn-backend/v1/health";

interface Sent {
  path: string;
  authorization: string | null;
}

/** A platform behind a caller's `fetch`: health answers this SDK's version, anything else an empty page. */
function platform() {
  const sent: Sent[] = [];
  const fetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    const { pathname } = new URL(String(url));
    sent.push({ path: pathname, authorization: new Headers(init?.headers).get("authorization") });
    const body = pathname === HEALTH ? { ServerVersion: pkg.version } : { entries: [] };
    return new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });
  });
  return { fetch: fetch as unknown as typeof globalThis.fetch, sent };
}

beforeEach(() => {
  // Nothing may leave through the platform's own fetch once a caller supplied one.
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => {
      throw new Error("global fetch used");
    }),
  );
});
afterEach(() => {
  resetLifecycleCaches();
  vi.unstubAllGlobals();
});

describe("browser createClient", () => {
  it("sends the version preflight and the call through the caller's fetch", async () => {
    const { fetch, sent } = platform();
    const bkn = createClient({ baseUrl: "https://bkn.example/", fetch, token: "t-1" });

    await bkn.kn.list();

    expect(sent.map((s) => s.path)).toEqual([HEALTH, expect.stringContaining("knowledge")]);
    expect(sent[1]?.authorization).toBe("Bearer t-1");
  });

  it("reads a token function at each request, so a renewed token is used next", async () => {
    const { fetch, sent } = platform();
    let token = "first";
    const bkn = createClient({ baseUrl: "https://bkn.example", fetch, token: () => token });

    await bkn.kn.list();
    token = "second";
    await bkn.kn.list();

    // The version preflight is anonymous, as on Node.
    expect(sent.map((s) => s.authorization)).toEqual([null, "Bearer first", "Bearer second"]);
  });

  it("refuses a token function that returns a promise instead of sending it", async () => {
    const { fetch, sent } = platform();
    const token = (async () => "t") as unknown as () => string;
    const bkn = createClient({ baseUrl: "https://bkn.example", fetch, token });

    await expect(bkn.kn.list()).rejects.toThrow(InputError);
    expect(sent.some((s) => s.authorization?.includes("[object Promise]"))).toBe(false);
  });

  it("sends no authorization at all when the caller's fetch authenticates", async () => {
    const { fetch, sent } = platform();
    const bkn = createClient({ baseUrl: "https://bkn.example", fetch });

    await bkn.kn.list();

    expect(sent.map((s) => s.authorization)).toEqual([null, null]);
  });

  it("defaults to the page's origin and the page's fetch", async () => {
    const { fetch, sent } = platform();
    vi.stubGlobal("fetch", fetch);
    vi.stubGlobal("location", { origin: "https://page.example" });

    const bkn = createClient({ token: "t" });
    await bkn.kn.list();

    expect(bkn.ctx.baseUrl).toBe("https://page.example");
    expect(sent).toHaveLength(2);
  });

  it("refuses to start without a base URL", () => {
    expect(() => createClient({ fetch: platform().fetch })).toThrow(InputError);
  });
});

/**
 * An MCP endpoint behind a caller's fetch: every `initialize` opens a new
 * transport session, and each `tools/call` records the session it rode on.
 */
function mcpPlatform() {
  let opened = 0;
  const used: string[] = [];
  const fetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    if (new URL(String(url)).pathname === HEALTH) {
      return new Response(JSON.stringify({ ServerVersion: pkg.version }));
    }
    const rpc = JSON.parse(String(init?.body ?? "{}")) as { method?: string };
    if (rpc.method === "initialize") opened += 1;
    if (rpc.method === "tools/call") {
      used.push(new Headers(init?.headers).get("mcp-session-id") ?? "");
    }
    return new Response(JSON.stringify({ jsonrpc: "2.0", result: { content: [] } }), {
      headers: { "mcp-session-id": `session-${opened}` },
    });
  });
  return { fetch: fetch as unknown as typeof globalThis.fetch, used };
}

describe("browser clients and the session caches", () => {
  const baseUrl = "https://sessions.example";
  const call = (ctx: Parameters<typeof callTool>[0]) =>
    callTool(ctx, "kn-sessions", "bkn_get_operation", {});

  it("keeps two token-less clients on separate MCP sessions", async () => {
    const { fetch, used } = mcpPlatform();
    const alice = createClient({ baseUrl, fetch });
    const bob = createClient({ baseUrl, fetch });

    await call(alice.ctx);
    await call(bob.ctx);
    await call(alice.ctx);

    expect(used).toEqual(["session-1", "session-2", "session-1"]);
  });

  it("opens a new session when the token function starts answering for someone else", async () => {
    const { fetch, used } = mcpPlatform();
    let token = "alice";
    const bkn = createClient({ baseUrl, fetch, token: () => token });

    await call(bkn.ctx);
    await call(bkn.ctx);
    token = "bob";
    await call(bkn.ctx);

    expect(used).toEqual(["session-1", "session-1", "session-2"]);
  });
});

describe("tlsFetch with a caller's fetch", () => {
  it("uses it even where it would otherwise detour through undici", async () => {
    const own = vi.fn(async () => new Response("ok"));
    const res = await tlsFetch(
      { insecure: true, fetch: own as unknown as typeof fetch },
      "https://x.example/a",
      undefined,
      600_000,
    );
    expect(await res.text()).toBe("ok");
    expect(own).toHaveBeenCalledTimes(1);
  });

  it("still retries a transient failure through it", async () => {
    vi.useFakeTimers();
    try {
      const own = vi
        .fn()
        .mockResolvedValueOnce(new Response("", { status: 503 }))
        .mockResolvedValue(new Response("ok"));
      const notices: RetryNotice[] = [];
      const pending = tlsFetch(
        { fetch: own as unknown as typeof fetch, onRetry: (n) => notices.push(n) },
        "https://x.example/a",
      );
      await vi.runAllTimersAsync();
      expect((await pending).status).toBe(200);
      expect(own).toHaveBeenCalledTimes(2);
      expect(notices).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });
});
