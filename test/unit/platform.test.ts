// Copyright (c) 2026 OpenBKN. All rights reserved.
// Licensed under the Apache License, Version 2.0. See the LICENSE file in the project root.

import { Command } from "commander";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import pkg from "../../package.json" with { type: "json" };
import { platformInfo } from "../../src/api/platform.js";
import { createClient } from "../../src/client.js";
import { platformCommand, renderPlatformInfo } from "../../src/commands/platform.js";
import type { RequestContext } from "../../src/types.js";

const BASE = "https://platform.example.com";
const ctx: RequestContext = { baseUrl: BASE, token: "tok", insecure: false, retry: false };

const CAPS = {
  licensed: true,
  edition: "professional",
  state: "valid",
  features: ["audit"],
  capabilities: ["execution_factory", "object_metrics"],
  limits: { users: 50 },
  extensions: ["execution_factory", "object_metrics", "sso"],
};

type Answer = Response | Error;

/** Stub fetch by path; record each call's URL and headers. */
function serve(health: Answer, caps: Answer) {
  const calls: Array<{ url: string; headers: Record<string, string> }> = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string | URL, init?: RequestInit) => {
      calls.push({ url: String(url), headers: (init?.headers ?? {}) as Record<string, string> });
      const answer = String(url).endsWith("/health") ? health : caps;
      if (answer instanceof Error) throw answer;
      return answer.clone();
    }),
  );
  return calls;
}

const healthOf = (version: string) => Response.json({ ServerVersion: version });

beforeEach(() => {
  vi.spyOn(process.stdout, "write").mockImplementation(() => true);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("platformInfo", () => {
  it("combines health and capabilities into one object", async () => {
    serve(healthOf(pkg.version), Response.json(CAPS));
    expect(await platformInfo(ctx)).toEqual({
      baseUrl: BASE,
      sdkVersion: pkg.version,
      platformVersion: pkg.version,
      compatible: true,
      edition: "professional",
      licensed: true,
      state: "valid",
      capabilities: ["execution_factory", "object_metrics"],
      features: ["audit"],
      limits: { users: 50 },
      extensions: ["execution_factory", "object_metrics", "sso"],
    });
  });

  it("reads ServerVersion wrapped in data, and ignores prerelease and build metadata", async () => {
    serve(
      Response.json({ data: { ServerVersion: `${pkg.version}-rc.1+abc` } }),
      Response.json(CAPS),
    );
    const info = await platformInfo(ctx);
    expect(info.platformVersion).toBe(`${pkg.version}-rc.1+abc`);
    expect(info.compatible).toBe(true);
  });

  it("reports a version mismatch instead of failing", async () => {
    serve(healthOf("9.9.9"), Response.json(CAPS));
    const info = await platformInfo(ctx);
    expect(info).toMatchObject({
      platformVersion: "9.9.9",
      compatible: false,
      edition: "professional",
    });
  });

  it("sends no credential to health, and the token only to capabilities on the same origin", async () => {
    const calls = serve(healthOf(pkg.version), Response.json(CAPS));
    await platformInfo(ctx);
    expect(calls.map((c) => c.url)).toEqual([
      `${BASE}/api/bkn-backend/v1/health`,
      `${BASE}/api/safe/v1/capabilities`,
    ]);
    expect(calls[0]?.headers.authorization).toBeUndefined();
    expect(calls[1]?.headers.authorization).toBe("Bearer tok");
  });

  it("degrades the edition when capabilities answer 401, keeping the version", async () => {
    serve(healthOf(pkg.version), new Response("no", { status: 401 }));
    const info = await platformInfo(ctx);
    expect(info.platformVersion).toBe(pkg.version);
    expect(info.compatible).toBe(true);
    expect(info.edition).toBeUndefined();
    expect(info.licensed).toBeUndefined();
    expect(info.capabilities).toBeUndefined();
    expect(info.editionError).toContain("HTTP 401");
  });

  it("renews a stored login's expired token and retries capabilities once", async () => {
    const calls: Array<{ url: string; authorization?: string }> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string | URL, init?: RequestInit) => {
        const headers = (init?.headers ?? {}) as Record<string, string>;
        calls.push({ url: String(url), authorization: headers.authorization });
        if (String(url).endsWith("/health")) return healthOf(pkg.version);
        if (String(url).endsWith("/capabilities")) {
          return headers.authorization === "Bearer NEW"
            ? Response.json(CAPS)
            : new Response("expired", { status: 401 });
        }
        // The token endpoint, reached by the renewal.
        return Response.json({ access_token: "NEW" });
      }),
    );
    const stored: RequestContext = {
      ...ctx,
      token: "OLD",
      refresh: { refreshToken: "RT", persist: () => {} },
    };

    const info = await platformInfo(stored);

    expect(info.edition).toBe("professional");
    expect(info.editionError).toBeUndefined();
    const reads = calls.filter((c) => c.url.endsWith("/capabilities"));
    expect(reads.map((c) => c.authorization)).toEqual(["Bearer OLD", "Bearer NEW"]);
  });

  it("degrades the version when health is down, keeping the edition", async () => {
    serve(new Error("connect ECONNREFUSED"), Response.json(CAPS));
    const info = await platformInfo(ctx);
    expect(info.platformVersion).toBeUndefined();
    expect(info.compatible).toBeUndefined();
    expect(info.versionError).toContain("ECONNREFUSED");
    expect(info.edition).toBe("professional");
  });

  it("treats a non-JSON health body, and a missing ServerVersion, as an unknown version", async () => {
    serve(new Response("<html>", { status: 200 }), Response.json(CAPS));
    expect((await platformInfo(ctx)).versionError).toContain("did not return JSON");
    serve(Response.json({ status: "ok" }), Response.json(CAPS));
    expect((await platformInfo(ctx)).versionError).toContain("ServerVersion");
  });

  it("reads an old platform without /capabilities as an unknown edition", async () => {
    serve(healthOf(pkg.version), new Response("nf", { status: 404 }));
    expect((await platformInfo(ctx)).editionError).toContain("HTTP 404");
  });

  it("is reachable as client.platform.info()", async () => {
    serve(healthOf(pkg.version), Response.json(CAPS));
    const info = await createClient({ baseUrl: BASE, token: "tok" }).platform.info();
    expect(info.edition).toBe("professional");
  });

  it("does not need a token for the version, and omits the auth header when there is none", async () => {
    const calls = serve(healthOf(pkg.version), new Response("no", { status: 401 }));
    await platformInfo({ ...ctx, token: "" });
    expect(calls[1]?.headers.authorization).toBeUndefined();
  });
});

describe("renderPlatformInfo", () => {
  it("prints a key/value table", async () => {
    serve(healthOf(pkg.version), Response.json(CAPS));
    const text = renderPlatformInfo(await platformInfo(ctx));
    expect(text).toBe(
      [
        `Base URL          ${BASE}`,
        `Platform version  ${pkg.version}`,
        `SDK version       ${pkg.version} (match)`,
        "Edition           professional",
        "Licensed          true",
        "State             valid",
        "Capabilities      execution_factory, object_metrics",
      ].join("\n"),
    );
  });
});

describe("openbkn platform info", () => {
  const run = async (...args: string[]) => {
    const root = new Command("openbkn")
      .exitOverride()
      .option("--base-url <url>")
      .option("--token <token>")
      .option("--json")
      .option("--compact");
    root.addCommand(platformCommand());
    await root.parseAsync(["--base-url", BASE, ...args], { from: "user" });
    return (process.stdout.write as ReturnType<typeof vi.fn>).mock.calls.map((c) => c[0]).join("");
  };

  it("prints the human view", async () => {
    serve(healthOf(pkg.version), Response.json(CAPS));
    const out = await run("--token", "tok", "platform", "info");
    expect(out).toContain("Edition           professional");
    expect(out).toContain(`${pkg.version} (match)`);
  });

  it("prints the full object with --json, and one line with --compact", async () => {
    serve(healthOf(pkg.version), Response.json(CAPS));
    const json = JSON.parse(await run("--token", "tok", "--json", "platform", "info"));
    expect(json).toMatchObject({
      edition: "professional",
      limits: { users: 50 },
      compatible: true,
    });
    vi.mocked(process.stdout.write).mockClear();
    const compact = await run("--token", "tok", "--compact", "platform", "info");
    expect(compact.trim().split("\n")).toHaveLength(1);
  });

  it("flags a version mismatch in the human view", async () => {
    serve(healthOf("9.9.9"), Response.json(CAPS));
    const out = await run("--token", "tok", "platform", "info");
    expect(out).toContain("Platform version  9.9.9");
    expect(out).toContain("MISMATCH");
  });

  it("reports the reason when capabilities are unreadable", async () => {
    serve(healthOf(pkg.version), new Response("no", { status: 401 }));
    const out = await run("--token", "tok", "platform", "info");
    expect(out).toMatch(/Edition +unknown \(GET \/api\/safe\/v1\/capabilities returned HTTP 401/);
    expect(out).toContain("Capabilities      unknown");
  });

  it("reports the reason when health is down", async () => {
    serve(new Error("connect ECONNREFUSED"), Response.json(CAPS));
    const out = await run("--token", "tok", "platform", "info");
    expect(out).toMatch(/Platform version +unknown \(GET \/api\/bkn-backend\/v1\/health failed/);
    expect(out).toContain(`SDK version       ${pkg.version} (unknown)`);
  });

  it("works signed out: the version shows, the edition is unknown", async () => {
    const calls = serve(healthOf(pkg.version), new Response("no", { status: 401 }));
    const out = await run("platform", "info");
    expect(out).toContain(`Platform version  ${pkg.version}`);
    expect(out).toContain("Edition           unknown");
    expect(calls[1]?.headers.authorization).toBeUndefined();
  });
});
