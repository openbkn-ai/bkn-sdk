import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { rawCall } from "../../src/api/call.js";
import { callToolRaw } from "../../src/api/context-loader.js";
import {
  EditionRequiredError,
  EditionRequiredToolError,
  professionalFeature,
  professionalToolFeature,
  resetEditionCache,
} from "../../src/api/edition.js";
import { request } from "../../src/api/http.js";
import type { RequestContext } from "../../src/types.js";
import { HttpError, ToolError, formatError } from "../../src/utils/errors.js";
import { verifiedContext } from "../setup/verified-context.js";

const ctx = verifiedContext<RequestContext>({
  baseUrl: "https://demo.example.com",
  token: "t",
  insecure: false,
});

function platform(edition: string | undefined) {
  const fetch = vi.fn(async (url: string | URL) => {
    const u = String(url);
    if (u.endsWith("/api/safe/v1/capabilities")) {
      return edition ? Response.json({ edition }) : new Response("nope", { status: 404 });
    }
    return Response.json({ error: "not found" }, { status: 404 });
  });
  vi.stubGlobal("fetch", fetch);
  return fetch;
}

const capCalls = (f: ReturnType<typeof platform>) =>
  f.mock.calls.filter(([u]) => String(u).endsWith("/safe/v1/capabilities")).length;

beforeEach(() => resetEditionCache());
afterEach(() => vi.unstubAllGlobals());

describe("professionalFeature", () => {
  it.each([
    ["/api/agent-operator-integration/v1/tool-box", "Toolboxes and tools"],
    ["/api/agent-operator-integration/v1/skills/abc", "Skills"],
    ["/api/agent-operator-integration/v1/mcp", "MCP Servers"],
    ["/api/agent-operator-integration/v1/function/execute", "Functions"],
    ["/api/bkn-backend/v1/knowledge-networks/k1/action-types", "Action types"],
    ["/api/bkn-backend/v1/knowledge-networks/k1/action-schedules/s", "Action schedules"],
    ["/api/ontology-query/v1/knowledge-networks/k1/action-executions/e", "Action executions"],
    ["/api/bkn-backend/v1/knowledge-networks/k1/capabilities", "Capability mounts"],
    ["/api/bkn-backend/v1/knowledge-networks/k1/object-metrics/m/versions", "Object metrics"],
    ["/api/bkn-backend/v1/knowledge-networks/k1/business-rules/r/links", "Business rules"],
    ["/api/bkn-backend/v1/knowledge-networks/k1/business-terms", "Business terms"],
  ])("%s -> %s", (path, feature) => expect(professionalFeature(path)).toBe(feature));

  it("leaves Community routes alone", () => {
    expect(professionalFeature("/api/bkn-backend/v1/knowledge-networks/k1/object-types")).toBe(
      undefined,
    );
    expect(professionalFeature("/api/safe/v1/capabilities")).toBe(undefined);
  });
});

describe("request on a Professional route", () => {
  it("reports the edition on Community, reading capabilities once", async () => {
    const f = platform("community");
    const err = (await request(ctx, "/api/agent-operator-integration/v1/tool-box").catch(
      (e: unknown) => e,
    )) as HttpError;
    expect(err).toBeInstanceOf(EditionRequiredError);
    expect(err).toBeInstanceOf(HttpError);
    expect(err.status).toBe(404);
    expect(formatError(err)).toContain("require the Professional edition");
    await request(ctx, "/api/bkn-backend/v1/knowledge-networks/k/action-types").catch(() => {});
    expect(capCalls(f)).toBe(1);
  });

  it("keeps the plain 404 on Professional", async () => {
    platform("professional");
    const err = (await request(ctx, "/api/agent-operator-integration/v1/tool-box/x").catch(
      (e: unknown) => e,
    )) as HttpError;
    expect(err).not.toBeInstanceOf(EditionRequiredError);
    expect(err.status).toBe(404);
  });

  it("keeps the plain 404 when the edition cannot be read", async () => {
    platform(undefined);
    const err = (await request(ctx, "/api/agent-operator-integration/v1/mcp").catch(
      (e: unknown) => e,
    )) as HttpError;
    expect(err).not.toBeInstanceOf(EditionRequiredError);
  });

  it("does not read the edition for a Community route", async () => {
    const f = platform("community");
    await request(ctx, "/api/bkn-backend/v1/knowledge-networks/k/object-types").catch(() => {});
    expect(capCalls(f)).toBe(0);
  });
});

describe("Context Loader MCP on a Professional tool", () => {
  const mcpCtx = verifiedContext<RequestContext>({
    baseUrl: "https://mcp.example.com",
    token: "t",
    insecure: false,
  });

  function mcpPlatform(edition: string | undefined, error: { code: number; message: string }) {
    const fetch = vi.fn(async (url: string | URL, init?: RequestInit) => {
      const u = String(url);
      if (u.endsWith("/api/safe/v1/capabilities")) {
        return edition ? Response.json({ edition }) : new Response("nope", { status: 404 });
      }
      const body = typeof init?.body === "string" ? JSON.parse(init.body) : {};
      if (body.method === "initialize") {
        return new Response(JSON.stringify({ jsonrpc: "2.0", id: body.id, result: {} }), {
          headers: { "mcp-session-id": "s1" },
        });
      }
      if (body.method === "tools/call") {
        return Response.json({ jsonrpc: "2.0", id: body.id, error });
      }
      return new Response("{}", { status: 202 });
    });
    vi.stubGlobal("fetch", fetch);
    return fetch;
  }

  const missing = { code: -32602, message: "tool 'execute_action' not found" };

  it("names the feature on Community", async () => {
    mcpPlatform("community", missing);
    const err = await callToolRaw(mcpCtx, "kn-a", "execute_action", {}).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(EditionRequiredToolError);
    expect(err).toBeInstanceOf(ToolError);
    expect((err as EditionRequiredToolError).feature).toBe("Action types");
    expect(formatError(err)).toContain("require the Professional edition");
  });

  it("keeps the original error on Professional", async () => {
    mcpPlatform("professional", missing);
    const err = await callToolRaw(mcpCtx, "kn-b", "execute_action", {}).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ToolError);
    expect(err).not.toBeInstanceOf(EditionRequiredToolError);
  });

  it("keeps the original error when the edition is unknown", async () => {
    mcpPlatform(undefined, missing);
    const err = await callToolRaw(mcpCtx, "kn-c", "query_metric", {}).catch((e: unknown) => e);
    expect(err).not.toBeInstanceOf(EditionRequiredToolError);
  });

  it("leaves Community tools and unrelated failures alone", async () => {
    const f = mcpPlatform("community", { code: -32602, message: "tool 'run_cypher' not found" });
    const err = await callToolRaw(mcpCtx, "kn-d", "run_cypher", {}).catch((e: unknown) => e);
    expect(err).not.toBeInstanceOf(EditionRequiredToolError);
    expect(capCalls(f as never)).toBe(0);
    mcpPlatform("community", { code: -32000, message: "boom" });
    const other = await callToolRaw(mcpCtx, "kn-e", "list_skills", {}).catch((e: unknown) => e);
    expect(other).not.toBeInstanceOf(EditionRequiredToolError);
  });
});

describe("professionalToolFeature and Context Loader REST mirrors", () => {
  it("maps tools and mirror paths", () => {
    expect(professionalToolFeature("query_metric")).toBe("Object metrics");
    expect(professionalToolFeature("read_skill_file")).toBe("Skills");
    expect(professionalToolFeature("run_cypher")).toBe(undefined);
    expect(professionalToolFeature("constructor")).toBe(undefined);
    expect(professionalFeature("/api/agent-retrieval/v1/kn/execute_action")).toBe("Action types");
    expect(professionalFeature("/api/agent-retrieval/v1/kn/search_schema")).toBe(undefined);
  });
});

describe("rawCall hint", () => {
  const url = "/api/agent-operator-integration/v1/tool-box";

  it("adds a hint on Community and keeps status and body", async () => {
    platform("community");
    const res = await rawCall(ctx, url);
    expect(res.status).toBe(404);
    expect(res.body).toContain("not found");
    expect(res.hint).toContain("require the Professional edition");
  });

  it("adds nothing on Professional, unknown edition, Community routes or non-404", async () => {
    platform("professional");
    expect((await rawCall(ctx, url)).hint).toBeUndefined();
    resetEditionCache();
    platform(undefined);
    expect((await rawCall(ctx, url)).hint).toBeUndefined();
    resetEditionCache();
    const f = platform("community");
    expect(
      (await rawCall(ctx, "/api/bkn-backend/v1/knowledge-networks/k/object-types")).hint,
    ).toBeUndefined();
    expect(capCalls(f)).toBe(0);
  });
});
