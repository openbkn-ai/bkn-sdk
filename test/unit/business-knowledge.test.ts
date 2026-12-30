// Copyright (c) 2026 OpenBKN. All rights reserved.
// Licensed under the Apache License, Version 2.0. See the LICENSE file in the project root.

import { afterEach, describe, expect, it, vi } from "vitest";
import { buildProgram } from "../../src/cli-program.js";
import { kn } from "../../src/resources/knowledge-networks.js";
import type { RequestContext } from "../../src/types.js";
import { verifiedContext } from "../setup/verified-context.js";

const BASE = "/api/bkn-backend/v1/knowledge-networks/kn";
const RULE = {
  id: "r1",
  code: "R-001",
  title: "Late orders",
  text: "An order is late after 3 days.",
  source: "Handbook 4.2",
  effective_date: "2027-01-01",
  enabled: true,
  revision: 4,
  links: [],
};

const TERM = {
  id: "t1",
  term: "purchase order",
  definition: "An order to a supplier.",
  category: "Purchasing",
  source: "",
  spellings: [
    { text: "PO", kind: "abbreviation" },
    { text: "buy order", kind: "alias" },
  ],
};

/** Answers every request with the body, or with what it returns, and records what was sent. */
function stub(status = 200, answer: unknown = RULE) {
  const sent: Array<{ method: string; path: string; query: object; body: unknown }> = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: URL | string, init: RequestInit) => {
      const url = new URL(input);
      const request = {
        method: init.method ?? "GET",
        path: url.pathname,
        query: Object.fromEntries(url.searchParams),
        body: init.body ? JSON.parse(String(init.body)) : undefined,
      };
      sent.push(request);
      const body = typeof answer === "function" ? answer(request) : answer;
      return new Response(status === 204 ? null : JSON.stringify(body), {
        status,
        headers: { "content-type": "application/json" },
      });
    }),
  );
  return sent;
}

const api = () =>
  kn(
    verifiedContext<RequestContext>({
      baseUrl: "https://example.test",
      token: "t",
      insecure: false,
    }),
  );

async function run(group: "business-rule" | "business-term", ...args: string[]) {
  const output = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
  vi.stubEnv("BKN_SKIP_VERSION_CHECK", "1");
  const global = ["--base-url", "https://example.test", "--token", "t", "--json"];
  await buildProgram().parseAsync([...global, "bkn", group, ...args], { from: "user" });
  return JSON.parse(output.mock.calls.map(([chunk]) => String(chunk)).join(""));
}

afterEach(() => {
  process.exitCode = undefined;
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("kn.businessRules", () => {
  const rules = () => api().businessRules("kn");
  type Rules = ReturnType<typeof rules>;
  const metric = { target_kind: "metric", target_id: "m1" } as const;

  it.each<[string, (api: Rules) => Promise<unknown>, string, string, unknown?]>([
    ["list", (r) => r.list(), "GET", "/business-rules"],
    ["get", (r) => r.get("r/1"), "GET", "/business-rules/r%2F1"],
    ["create", (r) => r.create({ text: "x" }), "POST", "/business-rules", { text: "x" }],
    [
      "update",
      (r) => r.update("r1", { text: "x", revision: 4 }),
      "PUT",
      "/business-rules/r1",
      { text: "x", revision: 4 },
    ],
    [
      "link",
      (r) => r.link("r1", { kind: "object_type", id: "order" }),
      "POST",
      "/business-rules/r1/links",
      { kind: "object_type", id: "order" },
    ],
    [
      "unlink",
      (r) => r.unlink("r1", { kind: "action_type", id: "a/b" }),
      "DELETE",
      "/business-rules/r1/links/action_type/a%2Fb",
    ],
    ["revisions", (r) => r.revisions("r1"), "GET", "/business-rules/r1/revisions"],
    [
      "restore",
      (r) => r.restore("r1", 2, 4),
      "POST",
      "/business-rules/r1/revisions/2/restore",
      { revision: 4 },
    ],
    ["conversions", (r) => r.conversions("r1"), "GET", "/business-rules/r1/conversions"],
    [
      "recordConversion",
      (r) => r.recordConversion("r1", metric),
      "POST",
      "/business-rules/r1/conversions",
      metric,
    ],
    ["settings", (r) => r.settings(), "GET", "/business-knowledge/settings"],
    [
      "saveSettings",
      (r) => r.saveSettings({ rule_review: true }),
      "PUT",
      "/business-knowledge/settings",
      { rule_review: true },
    ],
  ])("%s calls its route", async (_name, act, method, path, body) => {
    const sent = stub();
    await act(rules());
    expect(sent).toEqual([{ method, path: BASE + path, query: {}, body }]);
  });

  it("accepts the empty answer of both deletes", async () => {
    const sent = stub(204);
    await rules().delete("r1");
    await rules().deleteConversion("r1", "c1");
    expect(sent.map(({ method, path }) => [method, path])).toEqual([
      ["DELETE", `${BASE}/business-rules/r1`],
      ["DELETE", `${BASE}/business-rules/r1/conversions/c1`],
    ]);
  });
});

describe("bkn business-rule", () => {
  it("passes list filters as query parameters", async () => {
    const sent = stub();
    await run(
      "business-rule",
      "list",
      "kn",
      "--enabled",
      "false",
      "--object-type",
      "order",
      "--missing-link",
    );
    expect(sent[0]?.query).toEqual({
      enabled: "false",
      object_type_id: "order",
      missing_link: "true",
      limit: "30",
    });
  });

  it("creates a rule with links of both kinds", async () => {
    const sent = stub();
    await run(
      "business-rule",
      ...["create", "kn", "--text", "x", "--enabled", "false"],
      ...["--object-types", "order, item", "--action-types", "ship"],
    );
    expect(sent[0]?.body).toEqual({
      text: "x",
      enabled: false,
      links: [
        { kind: "object_type", id: "order" },
        { kind: "object_type", id: "item" },
        { kind: "action_type", id: "ship" },
      ],
    });
  });

  it("keeps the fields an update does not name, and can clear one", async () => {
    const sent = stub();
    await run(
      "business-rule",
      "update",
      "kn",
      "r1",
      "--text",
      "After 5 days.",
      "--effective-date",
      "",
    );
    expect(sent.map((request) => request.method)).toEqual(["GET", "PUT"]);
    expect(sent[1]?.body).toEqual({
      text: "After 5 days.",
      title: RULE.title,
      source: RULE.source,
      effective_date: "",
      revision: 4,
    });
  });

  it("restores against the current revision", async () => {
    const sent = stub();
    await run("business-rule", "restore", "kn", "r1", "--revision", "2");
    expect(sent[1]).toMatchObject({
      path: `${BASE}/business-rules/r1/revisions/2/restore`,
      body: { revision: 4 },
    });
  });

  it.each([
    [["update", "kn", "r1"], "Nothing to change"],
    [["link", "kn", "r1"], "either --object-type or --action-type"],
    [["unlink", "kn", "r1", "--object-type", "a", "--action-type", "b"], "either --object-type"],
    [["create", "kn", "--text", "x", "--enabled", "yes"], "--enabled must be one of"],
  ])("refuses %j before any request", async (args, message) => {
    const sent = stub();
    await expect(run("business-rule", ...args)).rejects.toThrow(message);
    expect(sent).toEqual([]);
  });
});

describe("kn.businessTerms", () => {
  const terms = () => api().businessTerms("kn");
  type Terms = ReturnType<typeof terms>;
  const batch = { import_id: "i1", terms: [{ term: "x" }] };

  it.each<[string, (t: Terms) => Promise<unknown>, string, string, unknown?]>([
    ["list", (t) => t.list(), "GET", "/business-terms"],
    ["create", (t) => t.create({ term: "x" }), "POST", "/business-terms", { term: "x" }],
    [
      "update",
      (t) => t.update("t/1", { term: "x" }),
      "PUT",
      "/business-terms/t%2F1",
      { term: "x" },
    ],
    [
      "setStatus",
      (t) => t.setStatus(["t1", "t2"], "confirm"),
      "POST",
      "/business-terms/status",
      { term_ids: ["t1", "t2"], action: "confirm" },
    ],
    ["import", (t) => t.import(batch), "POST", "/business-terms/import", batch],
    ["changes", (t) => t.changes(), "GET", "/business-terms/changes"],
    ["lookup", (t) => t.lookup(["PO"]), "POST", "/business-terms/lookup", { texts: ["PO"] }],
  ])("%s calls its route", async (_name, act, method, path, body) => {
    const sent = stub();
    await act(terms());
    expect(sent).toEqual([{ method, path: BASE + path, query: {}, body }]);
  });

  it("accepts the empty answer of a delete", async () => {
    const sent = stub(204);
    await terms().delete("t1");
    expect(sent[0]).toMatchObject({ method: "DELETE", path: `${BASE}/business-terms/t1` });
  });
});

describe("bkn business-term", () => {
  it("finds the term on a later page and replaces only the given kind of spelling", async () => {
    const sent = stub(200, (request: { method: string; query: { offset?: string } }) =>
      request.method === "PUT"
        ? TERM
        : { entries: request.query.offset === "1000" ? [TERM] : [{ id: "t0" }], total_count: 1001 },
    );
    await run("business-term", "update", "kn", "t1", "--aliases", "order", "--category", "");
    expect(sent.map((request) => request.method)).toEqual(["GET", "GET", "PUT"]);
    expect(sent[2]?.body).toEqual({
      term: TERM.term,
      definition: TERM.definition,
      category: "",
      source: "",
      spellings: [
        { text: "PO", kind: "abbreviation" },
        { text: "order", kind: "alias" },
      ],
    });
  });

  it("writes nothing when the term is not in the network", async () => {
    const sent = stub(200, { entries: [], total_count: 0 });
    await expect(run("business-term", "update", "kn", "t9", "--term", "x")).rejects.toThrow(
      "not in this network",
    );
    expect(sent.map((request) => request.method)).toEqual(["GET"]);
  });

  it("imports in batches of one import and reports positions in the whole array", async () => {
    const sent = stub(200, (request: { body: { terms: unknown[] } }) => ({
      added: request.body.terms.length - 1,
      merged: 0,
      skipped: 0,
      failed: 1,
      rows: [{ index: 0, term: "", status: "failed", reason: "term_required" }],
    }));
    const rows = Array.from({ length: 5001 }, (_, i) => ({ term: `t${i}` }));
    const result = await run("business-term", "import", "kn", "--body", JSON.stringify(rows));
    const bodies = sent.map((request) => request.body as { import_id: string; terms: unknown[] });
    expect(bodies.map((body) => body.terms.length)).toEqual([5000, 1]);
    expect(new Set(bodies.map((body) => body.import_id))).toEqual(new Set([result.import_id]));
    expect(result).toMatchObject({ added: 4999, failed: 2, rows: [{ index: 0 }, { index: 5000 }] });
    expect(process.exitCode).toBe(1);
  });

  it("names the import when a later batch fails, so a repeat finishes the same one", async () => {
    let batches = 0;
    const sent = stub(200, () => {
      batches += 1;
      if (batches > 1) throw new Error("connection lost");
      return { added: 5000, merged: 0, skipped: 0, failed: 0, rows: [] };
    });
    const hint = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    const rows = Array.from({ length: 5001 }, (_, index) => ({ term: `t${index}` }));
    await expect(
      run("business-term", "import", "kn", "--body", JSON.stringify(rows)),
    ).rejects.toThrow();
    const { import_id: id } = sent[0]?.body as { import_id: string };
    const said = hint.mock.calls.map(([chunk]) => String(chunk)).join("");
    expect(said).toContain("The first 5000 rows are imported");
    expect(said).toContain(`--import-id ${id}`);
  });

  it.each([
    [["update", "kn", "t1"], "Nothing to change"],
    [["confirm", "kn", ","], "at least one term id"],
    [["import", "kn", "--body", "{}"], "non-empty JSON array"],
    [["import", "kn", "--body", "[]"], "non-empty JSON array"],
  ])("refuses %j before any request", async (args, message) => {
    const sent = stub();
    await expect(run("business-term", ...args)).rejects.toThrow(message);
    expect(sent).toEqual([]);
  });
});
