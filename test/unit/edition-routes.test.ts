import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { rawCall } from "../../src/api/call.js";
import {
  EditionRequiredError,
  editionMessage,
  professionalFeature,
  resetEditionCache,
} from "../../src/api/edition.js";
import { request } from "../../src/api/http.js";
import type { RequestContext } from "../../src/types.js";
import { HttpError, formatError, toExitCode } from "../../src/utils/errors.js";
import { verifiedContext } from "../setup/verified-context.js";

/**
 * The same cases run in `python/tests/test_edition_cases.py` against the Python
 * SDK, so the two read one table (`python/bkn_osdk/edition_routes.json`) and one
 * set of expectations.
 */
interface Case {
  name: string;
  method: string;
  path: string;
  status: number;
  body: string;
  edition: string | null;
  expect: null | { feature: string; required: string; current: string; message: string };
}

const cases = JSON.parse(
  readFileSync(new URL("../../python/tests/edition_cases.json", import.meta.url), "utf8"),
) as Case[];

const ctx = verifiedContext<RequestContext>({
  baseUrl: "https://editions.example.com",
  token: "t",
  insecure: false,
  // A 502/503 would otherwise be retried with backoff before it is explained.
  retry: false,
});

function platform(c: Case) {
  const fetch = vi.fn(async (url: string | URL) => {
    const u = new URL(String(url));
    if (u.pathname === "/api/safe/v1/capabilities") {
      return c.edition
        ? Response.json({ edition: c.edition })
        : new Response("no", { status: 404 });
    }
    if (u.pathname !== c.path) return new Response("{}", { status: 404 });
    const html = c.body.trimStart().startsWith("<");
    return new Response(c.body, {
      status: c.status,
      headers: { "content-type": html ? "text/html" : "application/json" },
    });
  });
  vi.stubGlobal("fetch", fetch);
  return fetch;
}

beforeEach(() => resetEditionCache());
afterEach(() => vi.unstubAllGlobals());

describe("edition cases shared with the Python SDK", () => {
  it.each(cases.map((c) => [c.name, c] as const))("%s", async (_name, c) => {
    platform(c);
    const err = (await request(ctx, c.path, { method: c.method, body: {} }).catch(
      (e: unknown) => e,
    )) as HttpError;
    expect(err).toBeInstanceOf(HttpError);
    // The status the platform answered with always survives.
    expect(err.status).toBe(c.status);
    if (!c.expect) {
      expect(err).not.toBeInstanceOf(EditionRequiredError);
      return;
    }
    expect(err).toBeInstanceOf(EditionRequiredError);
    const e = err as EditionRequiredError;
    expect(e.feature).toBe(c.expect.feature);
    expect(e.required).toBe(c.expect.required);
    expect(e.current).toBe(c.expect.current);
    expect(e.message).toBe(c.expect.message);
    expect(e.body).toBe(c.body);
    // An edition refusal is not an auth failure, even on a 403.
    expect(toExitCode(e)).toBe(1);
    expect(formatError(e)).toContain(c.expect.message);
  });
});

describe("the same cases through a raw call", () => {
  // `openbkn call` prints the platform's answer untouched and adds a hint; the
  // hint must agree with what the request path concludes.
  it.each(cases.map((c) => [c.name, c] as const))("%s", async (_name, c) => {
    platform(c);
    const res = await rawCall(ctx, c.path, { method: c.method, data: "{}" });
    expect(res.status).toBe(c.status);
    expect(res.body).toBe(c.body);
    if (!c.expect) {
      expect(res.hint).toBeUndefined();
      return;
    }
    expect(res.hint).toContain(c.expect.message.slice(0, -1));
  });
});

describe("edition message and exit code", () => {
  it("keeps singular features grammatical", () => {
    expect(
      editionMessage(
        { feature: "Eval", required: "professional", plural: false, orHigher: false },
        "community",
      ),
    ).toBe("Eval requires the Professional edition; this platform is Community.");
  });

  it("still exits 3 for a plain 403 and 401", () => {
    expect(toExitCode(new HttpError(403, "Forbidden", ""))).toBe(3);
    expect(toExitCode(new HttpError(401, "Unauthorized", ""))).toBe(3);
  });

  it("routes with a method need the method to be known", () => {
    expect(professionalFeature("/api/safe/v1/admin/roles")).toBeUndefined();
    expect(professionalFeature("/api/safe/v1/admin/roles", "POST")).toBe("Custom role management");
  });

  it("reads the edition once per invocation", async () => {
    const c = cases.find((x) => x.name === "eval list on community") as Case;
    const f = platform(c);
    await request(ctx, c.path).catch(() => {});
    await request(ctx, c.path).catch(() => {});
    expect(f.mock.calls.filter(([u]) => String(u).endsWith("/safe/v1/capabilities")).length).toBe(
      1,
    );
  });

  it("keeps the original gateway hint when the edition is not the explanation", async () => {
    const c = cases.find((x) => x.name === "html 504 stays a gateway timeout") as Case;
    platform(c);
    const err = (await request(ctx, c.path).catch((e: unknown) => e)) as HttpError;
    expect(err).not.toBeInstanceOf(EditionRequiredError);
    expect(err.gateway).toBe(true);
    expect(err.hint).toContain("timed out");
  });

  it("hints on a raw call for a method-specific Enterprise route", async () => {
    const c = cases.find((x) => x.name === "row-filter on professional says enterprise") as Case;
    platform(c);
    const res = await rawCall(ctx, c.path, { method: "PATCH", data: "{}" });
    expect(res.status).toBe(404);
    expect(res.hint).toBe(
      "Row-filter policies require the Enterprise edition; this platform is Professional (HTTP 404 means the route is not part of it).",
    );
  });
});
