import { Command } from "commander";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import pkg from "../../package.json" with { type: "json" };
import { vegaCommand } from "../../src/commands/vega.js";
import { writeVersionCheckCache } from "../../src/config/store.js";

const base = ["--base-url", "https://api.example.com", "--token", "t", "vega", "resource"];
function cli() {
  return new Command("openbkn")
    .exitOverride()
    .option("--base-url <url>")
    .option("--token <token>")
    .addCommand(vegaCommand());
}
beforeEach(() => {
  writeVersionCheckCache("https://api.example.com", {
    serverVersion: pkg.version,
    checkedAt: new Date().toISOString(),
  });
  vi.spyOn(process.stdout, "write").mockImplementation(() => true);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("API Resource CLI", () => {
  it("prints the observed API response candidate and guidance for an ambiguous draft", async () => {
    const draft =
      '{"catalog_id":"c1","category":"api","api_effect_type":"read","api_definition":{"request":{"method":"GET","path":"/records"},"variables":{"minimum":{"value":1234567890.123456789012345678}}},"api_validation":{"filter_condition":{"operation":"eq","field":"id","value":9007199254740993}}}';
    const sample = {
      schema_definition: [],
      entries: [],
      api_definition: {
        response: {
          content_type: "application/json",
          statuses: { 200: { description: "Observed response", schema: { type: "object" } } },
        },
      },
      api_preview: {
        status_code: 200,
        content_type: "application/json",
        state: "choose_result_rows",
        result_rows_candidates: ["$.items", "$.orders"],
      },
    };
    const fetchMock = vi.fn(async (_url: unknown, _init?: RequestInit) => Response.json(sample));
    vi.stubGlobal("fetch", fetchMock);
    const args = [...base, "preview", "--data", draft];

    await cli().parseAsync(args, { from: "user" });

    expect(String(fetchMock.mock.calls[0]?.[0])).toContain("/resources/preview");
    expect(fetchMock.mock.calls[0]?.[1]?.body).toBe(draft);
    const output = vi.mocked(process.stdout.write);
    const text = output.mock.calls.map(([chunk]) => String(chunk)).join("");
    expect(text).toContain("Observed HTTP 200");
    expect(text).toContain("Choose result_rows");
    expect(text).toContain("$.items");
    expect(text).toContain("Candidate response definition");
    expect(text).toContain("Observed response");

    output.mockClear();
    await cli()
      .option("--json")
      .parseAsync(["--json", ...args], { from: "user" });
    expect(JSON.parse(output.mock.calls.map(([chunk]) => String(chunk)).join(""))).toEqual(sample);
  });

  it("accepts a null API definition and api_validation when previewing a saved resource", async () => {
    const draft = {
      catalog_id: "c1",
      id: "r1",
      category: "api",
      api_effect_type: "read",
      api_definition: null,
      api_validation: null,
    };
    const sample = {
      schema_definition: [],
      entries: [],
      api_preview: { status_code: 204, content_type: "", state: "provide_schema" },
    };
    const fetchMock = vi.fn(async (_url: unknown, _init?: RequestInit) => Response.json(sample));
    vi.stubGlobal("fetch", fetchMock);

    await cli().parseAsync([...base, "preview", "--data", JSON.stringify(draft)], { from: "user" });

    expect(String(fetchMock.mock.calls[0]?.[0])).toContain("/resources/preview");
    expect(JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body))).toEqual(draft);
  });

  it("creates a read-only API with literal response keys and precise numeric schema metadata", async () => {
    const fetchMock = vi.fn(
      async (_url: unknown, _init?: RequestInit) => new Response('{"id":"r1"}'),
    );
    vi.stubGlobal("fetch", fetchMock);
    await cli().parseAsync(
      [
        ...base,
        "create",
        "--catalog-id",
        "c1",
        "--name",
        "records",
        "--category",
        "api",
        "--api-definition",
        '{"request":{"method":"GET","path":"/records"},"response":{"content_type":"application/json","statuses":{"200":{"description":"Rows","schema":{"type":"array"},"result_rows":""}}},"success_rule":{"http_status":[200]}}',
        "--schema-definition",
        '[{"name":"metrics.amount","original_name":"metrics.amount","type":"decimal","filterable":true,"attributes":{"precision":18,"scale":2,"display_sample":1234567890123456.78}},{"name":"_id","original_name":"_id","type":"string","filterable":false}]',
        "--api-validation",
        '{"filter_condition":{"operation":"eq","field":"metrics.amount","value":1234567890123456.78}}',
      ],
      { from: "user" },
    );
    const body = String(fetchMock.mock.calls[0]?.[1]?.body);
    expect(body).toContain('"display_sample":1234567890123456.78');
    expect(body).toContain('"value":1234567890123456.78');
    expect(body).toContain('"api_effect_type":"read"');
    expect(JSON.parse(body).api_validation.filter_condition).toMatchObject({
      field: "metrics.amount",
    });
    expect(JSON.parse(body).schema_definition).toMatchObject([
      { name: "metrics.amount", original_name: "metrics.amount" },
      { name: "_id", original_name: "_id" },
    ]);
    expect(JSON.parse(body)).not.toHaveProperty("validation");
  });

  it("updates an API definition with precise input from --api-validation", async () => {
    const current = {
      id: "r1",
      catalog_id: "c1",
      name: "records",
      category: "api",
      status: "active",
      enabled: true,
      source_identifier: "r1",
      creator: { id: "u", type: "user" },
      updater: { id: "u", type: "user" },
      create_time: 1,
      update_time: 2,
      api_effect_type: "read",
    };
    const fetchMock = vi.fn(async (_url: unknown, init?: RequestInit) =>
      init?.method === "PUT"
        ? new Response(null, { status: 204 })
        : Response.json({ entries: [current] }),
    );
    vi.stubGlobal("fetch", fetchMock);

    await cli().parseAsync(
      [
        ...base,
        "update",
        "r1",
        "--api-definition",
        '{"request":{"method":"GET","path":"/updated-records"},"response":{"content_type":"application/json","statuses":{"200":{"description":"Rows","schema":{"type":"array"},"result_rows":""}}},"success_rule":{"http_status":[200]}}',
        "--api-validation",
        '{"filter_condition":{"operation":"eq","field":"id","value":9007199254740993},"paging":{"limit":3}}',
      ],
      { from: "user" },
    );

    const body = String(fetchMock.mock.calls[1]?.[1]?.body);
    expect(fetchMock.mock.calls[1]?.[1]?.method).toBe("PUT");
    expect(body).toContain('"value":9007199254740993');
    expect(JSON.parse(body).api_validation.paging).toEqual({ limit: 3 });
    expect(JSON.parse(body)).not.toHaveProperty("validation");
  });

  it("queries through the existing route with exact filter values and no implicit paging", async () => {
    const fetchMock = vi.fn(
      async (_url: unknown, _init?: RequestInit) =>
        new Response('{"entries":[{"amount":1234567890123456.78}]}'),
    );
    vi.stubGlobal("fetch", fetchMock);
    await cli().parseAsync(
      [
        ...base,
        "query",
        "r1",
        "--paging",
        "null",
        "--precise-numbers",
        "--filter",
        '{"operation":"eq","field":"amount","value":1234567890123456.78}',
      ],
      { from: "user" },
    );
    const [url, init] = fetchMock.mock.calls[0] ?? [];
    expect(String(url)).toContain("/resources/r1/data");
    expect(init?.body).toContain('"value":1234567890123456.78');
    expect(JSON.parse(String(init?.body))).not.toHaveProperty("paging");
    expect(
      vi
        .mocked(process.stdout.write)
        .mock.calls.map(([line]) => String(line))
        .join(""),
    ).toContain("1234567890123456.78");
  });

  it.each([
    "[]",
    "false",
    '{"cursor":"opaque"}',
    '{"limit":-1}',
    '{"mode":"cursor"}',
    '{"offset":9007199254740993}',
    '{"limit":9007199254740993}',
  ])("rejects invalid explicit paging before HTTP: %s", async (paging) => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    await expect(
      cli().parseAsync([...base, "query", "r1", "--paging", paging], { from: "user" }),
    ).rejects.toThrow();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
