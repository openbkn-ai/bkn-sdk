// Copyright (c) 2026 OpenBKN. All rights reserved.
// Licensed under the Apache License, Version 2.0. See the LICENSE file in the project root.

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import pkg from "../../package.json" with { type: "json" };
import { rawCall } from "../../src/api/call.js";
import { request } from "../../src/api/http.js";
import {
  VersionCompatibilityError,
  baseVersion,
  configureVersionCheck,
} from "../../src/api/version-check.js";
import { readVersionCheckCache, writeVersionCheckCache } from "../../src/config/store.js";
import type { RequestContext } from "../../src/types.js";

const sdkVersion = pkg.version;
/* A platform reports a stable version, so the fixtures standing in for one must not carry this
 * package's prerelease suffix: appending another one would make baseVersion strip both. */
const stableVersion = baseVersion(sdkVersion) ?? sdkVersion;

function ctx(
  mode: "memory" | "cli" = "memory",
  baseUrl = "https://demo.example.com",
): RequestContext {
  const context: RequestContext = {
    baseUrl,
    token: "token",
    insecure: false,
  };
  configureVersionCheck(context, mode);
  return context;
}

function route(version = stableVersion, business = { ok: true }) {
  return vi.fn(async (input: string | URL, _init?: RequestInit) => {
    const path = new URL(String(input)).pathname;
    if (path === "/api/bkn-backend/v1/health")
      return new Response(JSON.stringify({ ServerVersion: version }), { status: 200 });
    return new Response(JSON.stringify(business), { status: 200 });
  });
}

afterEach(() => vi.unstubAllGlobals());

describe("platform version preflight", () => {
  it("accepts a matching platform version and sends the business request", async () => {
    const fetch = route();
    vi.stubGlobal("fetch", fetch);

    await expect(request(ctx(), "/api/bkn-backend/v1/knowledge-networks")).resolves.toEqual({
      ok: true,
    });
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(new URL(String(fetch.mock.calls[0]?.[0])).pathname).toBe("/api/bkn-backend/v1/health");
    expect((fetch.mock.calls[0]?.[1] as RequestInit | undefined)?.headers).toBeUndefined();
    expect(new URL(String(fetch.mock.calls[1]?.[0])).pathname).toBe(
      "/api/bkn-backend/v1/knowledge-networks",
    );
  });

  it("treats the SDK prerelease as compatible with its stable base version", async () => {
    expect(baseVersion(`${stableVersion}-rc.1`)).toBe(stableVersion);
    const fetch = route(stableVersion);
    vi.stubGlobal("fetch", fetch);

    await expect(request(ctx(), "/api/x")).resolves.toEqual({ ok: true });
  });

  it("reads ServerVersion from the standard response envelope", async () => {
    const fetch = vi.fn(async (input: string | URL) => {
      const body =
        new URL(String(input)).pathname === "/api/bkn-backend/v1/health"
          ? { data: { ServerVersion: stableVersion } }
          : { ok: true };
      return new Response(JSON.stringify(body), { status: 200 });
    });
    vi.stubGlobal("fetch", fetch);

    await expect(request(ctx(), "/api/x")).resolves.toEqual({ ok: true });
  });

  it("blocks the business request on a version mismatch", async () => {
    const fetch = route("0.1.4");
    vi.stubGlobal("fetch", fetch);

    const error = await request(ctx(), "/api/x").catch((reason) => reason);
    expect(error).toBeInstanceOf(VersionCompatibilityError);
    // The SDK version comes from package.json: a release bump must not fail this.
    expect((error as Error).message).toMatch(
      new RegExp(`SDK version ${sdkVersion.replace(/\./g, "\\.")}.*platform version 0\\.1\\.4`),
    );
    expect(fetch).toHaveBeenCalledOnce();
    expect(new URL(String(fetch.mock.calls[0]?.[0])).pathname).toBe("/api/bkn-backend/v1/health");
  });

  it("names the npm version to install without the platform's build suffix (#206)", async () => {
    vi.stubGlobal("fetch", route("0.1.4-main.20261024.sha1234567"));

    const message = String(((await request(ctx(), "/api/x").catch((r) => r)) as Error).message);
    expect(message).toContain("npm install -g @openbkn/bkn-sdk@0.1.4)");
    expect(message).not.toContain("bkn-sdk@0.1.4-main");
    // A development build may have no SDK release: the error points at the guidance, and the
    // switch stays an explicit choice rather than the default.
    expect(message).toContain("https://github.com/openbkn-ai/bkn-sdk#version-compatibility");
    expect(message).toContain("--skip-version-check");
    expect(message).not.toMatch(/^Login/);
  });

  it.each(["1", "true", "yes", " YES "])(
    "skips the preflight when BKN_SKIP_VERSION_CHECK is %j",
    async (value) => {
      process.env.BKN_SKIP_VERSION_CHECK = value;
      // A version this SDK can never match, so only the switch can let it through.
      const fetch = route("0.1.4");
      vi.stubGlobal("fetch", fetch);

      await expect(request(ctx(), "/api/x")).resolves.toEqual({ ok: true });
      expect(fetch).toHaveBeenCalledOnce();
      expect(new URL(String(fetch.mock.calls[0]?.[0])).pathname).toBe("/api/x");
    },
  );

  it.each(["0", "false", "no", "", "maybe"])(
    "keeps the preflight when BKN_SKIP_VERSION_CHECK is %j",
    async (value) => {
      process.env.BKN_SKIP_VERSION_CHECK = value;
      const fetch = route("0.1.4");
      vi.stubGlobal("fetch", fetch);

      await expect(request(ctx(), "/api/x")).rejects.toBeInstanceOf(VersionCompatibilityError);
    },
  );

  it("blocks when health does not return a valid server version", async () => {
    const fetch = vi.fn(
      async () => new Response(JSON.stringify({ status: "ok" }), { status: 200 }),
    );
    vi.stubGlobal("fetch", fetch);

    await expect(request(ctx(), "/api/x")).rejects.toThrow(/did not return a valid ServerVersion/);
    expect(fetch).toHaveBeenCalledOnce();
  });

  it("checks a programmatic client only once", async () => {
    const fetch = route();
    vi.stubGlobal("fetch", fetch);
    const client = ctx();

    await request(client, "/api/one");
    await request(client, "/api/two");

    expect(fetch).toHaveBeenCalledTimes(3); // health once, then two business requests
  });

  it("also gates the raw call escape hatch", async () => {
    const fetch = route();
    vi.stubGlobal("fetch", fetch);

    await expect(rawCall(ctx(), "/api/x")).resolves.toMatchObject({ status: 200 });
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("initializes version state for a manually constructed public context", async () => {
    const fetch = route();
    vi.stubGlobal("fetch", fetch);
    const publicCtx: RequestContext = {
      baseUrl: "https://demo.example.com",
      token: "token",
      insecure: false,
    };

    await expect(request(publicCtx, "/api/x")).resolves.toEqual({ ok: true });
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("rejects an absolute URL for another platform before checking or sending", async () => {
    const fetch = route();
    vi.stubGlobal("fetch", fetch);

    await expect(request(ctx(), "https://other.example.com/api/x")).rejects.toThrow(
      /differs from the configured platform/,
    );
    await expect(rawCall(ctx(), "https://other.example.com/api/x")).rejects.toThrow(
      /differs from the configured platform/,
    );
    expect(fetch).not.toHaveBeenCalled();
  });

  it("reuses a successful CLI check for 60 seconds across clients", async () => {
    const fetch = route();
    vi.stubGlobal("fetch", fetch);

    await request(ctx("cli"), "/api/one");
    await request(ctx("cli"), "/api/two");

    expect(fetch).toHaveBeenCalledTimes(3); // health once, then two business requests
    expect(readVersionCheckCache("https://demo.example.com")?.serverVersion).toBe(stableVersion);
  });

  it("rechecks the CLI version after its cache expires", async () => {
    writeVersionCheckCache("https://demo.example.com", {
      serverVersion: stableVersion,
      checkedAt: new Date(Date.now() - 60_001).toISOString(),
    });
    const fetch = route();
    vi.stubGlobal("fetch", fetch);

    await request(ctx("cli"), "/api/x");

    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("continues when the optional CLI cache cannot be written", async () => {
    const root = mkdtempSync(join(tmpdir(), "bkn-version-check-"));
    const blocked = join(root, "not-a-directory");
    writeFileSync(blocked, "blocked");
    const previous = process.env.BKN_CONFIG_DIR;
    process.env.BKN_CONFIG_DIR = blocked;
    const fetch = route();
    vi.stubGlobal("fetch", fetch);

    try {
      await expect(
        request(ctx("cli", "https://cache-write-fails.example.com"), "/api/x"),
      ).resolves.toEqual({
        ok: true,
      });
      expect(fetch).toHaveBeenCalledTimes(2);
    } finally {
      if (previous === undefined) delete process.env.BKN_CONFIG_DIR;
      else process.env.BKN_CONFIG_DIR = previous;
      rmSync(root, { force: true, recursive: true });
    }
  });
});
