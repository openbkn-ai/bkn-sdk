// Copyright (c) 2026 OpenBKN. All rights reserved.
// Licensed under the Apache License, Version 2.0. See the LICENSE file in the project root.

import { afterEach, expect, it, vi } from "vitest";
import { knowledgeBase, project } from "../../src/resources/documents.js";
import { evals } from "../../src/resources/evals.js";
import { kn } from "../../src/resources/knowledge-networks.js";
import type { RequestContext } from "../../src/types.js";
import { verifiedContext } from "../setup/verified-context.js";

const ctx = verifiedContext<RequestContext>({
  baseUrl: "https://example.test",
  token: "test-bearer",
  insecure: false,
});

function stub(body: unknown = {}) {
  const fetch = vi.fn(
    async (_url: URL, _init: RequestInit) =>
      new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } }),
  );
  vi.stubGlobal("fetch", fetch);
  return () => {
    expect(fetch).toHaveBeenCalledOnce();
    const call = fetch.mock.calls[0];
    if (!call) throw new Error("Expected an HTTP request.");
    return call;
  };
}

afterEach(() => vi.unstubAllGlobals());

it("reads draft event classes without attaching a conflicting legacy branch", async () => {
  const call = stub({ entries: [] });
  await kn(ctx).objectTypes("kn", { knVersion: "draft", draftRevision: 9n, kind: "event" });
  const [url] = call();
  expect(url.pathname).toBe("/api/bkn-backend/v1/knowledge-networks/kn/object-types");
  expect(Object.fromEntries(url.searchParams)).toEqual({
    kn_version: "draft",
    draft_revision: "9",
    kind: "event",
    limit: "-1",
  });
  expect(() => kn(ctx).objectTypes("kn", { knVersion: "draft", branch: "main" })).toThrow();
});

it("sends recognition filters and exposes the action-type entries envelope", async () => {
  const call = stub({ entries: [{ id: "recognize" }], total_count: 1 });
  const { entries } = await kn(ctx).actionTypes("kn", {
    operationKind: "event",
    eventClass: "material_shortage",
  });
  expect(entries[0]?.id).toBe("recognize");
  const [url] = call();
  expect(url.searchParams.get("operation_kind")).toBe("event");
  expect(url.searchParams.get("event_class")).toBe("material_shortage");
});

it("puts an optimistic guard on an explicit draft write", async () => {
  const call = stub();
  await kn(ctx).draft("kn").replace("object-types", "orders", { name: "Orders" }, 13n);
  const [url, init] = call();
  expect(url.pathname).toBe("/api/bkn-backend/v1/knowledge-networks/kn/object-types/orders");
  expect(url.searchParams.get("branch")).toBe("draft");
  expect(init.method).toBe("PUT");
  expect(new Headers(init.headers).get("if-match")).toBe("13");
});

it("publishes only through the version lifecycle endpoint with a retry key", async () => {
  const call = stub();
  await kn(ctx).versions("kn").publish(
    {
      expected_running_version: 2,
      expected_draft_revision: 9007199254740993n,
    },
    "publish-request",
  );
  const [url, init] = call();
  expect(url.pathname).toBe("/api/bkn-backend/v1/knowledge-networks/kn/versions");
  expect(init.body).toContain('"expected_draft_revision":9007199254740993');
  expect(new Headers(init.headers).get("idempotency-key")).toBe("publish-request");
});

it("looks up callable Eval functions on the registered management route", async () => {
  const call = stub();
  await evals(ctx).forNetwork("kn").request("listEvalReviewedFunctions", {});
  const [url, init] = call();
  expect(init.method).toBe("GET");
  expect(url.pathname).toBe("/api/bkn-backend/v1/knowledge-networks/kn/evals/runs/multi/functions");
});

it("reads project extraction coverage without requiring a written draft", async () => {
  const call = stub({ extraction: { state: "succeeded", coverage: [{ action: "pending" }] } });
  const result = await project(ctx).modelExtractions("project").apply("extract-1");
  const [url, init] = call();
  expect(init.method).toBe("POST");
  expect(url.pathname).toBe(
    "/api/bkn-project/v1/projects/project/kb/model-extractions/extract-1:apply",
  );
  expect(result.extraction.coverage?.[0]?.action).toBe("pending");
  expect(result.draft).toBeUndefined();
});

it("reads the public knowledge base response envelope", async () => {
  const call = stub({ data: { items: [], total: 0 }, success: true });
  const result = await knowledgeBase(ctx).documents(9007199254740993n, { page: 2 });
  const [url] = call();
  expect(url.pathname).toBe("/api/kb/v1/knowledge_base/datasets/9007199254740993/documents");
  expect(url.searchParams.get("page")).toBe("2");
  expect(result.data?.items).toEqual([]);
});
