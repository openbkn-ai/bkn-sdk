// Copyright (c) 2026 OpenBKN. All rights reserved.
// Licensed under the Apache License, Version 2.0. See the LICENSE file in the project root.

import { afterEach, expect, it, vi } from "vitest";
import { clientForContext } from "../../src/client.js";
import type { RequestContext } from "../../src/types.js";
import { verifiedContext } from "../setup/verified-context.js";

const ctx = verifiedContext<RequestContext>({
  baseUrl: "https://example.test",
  token: "test-bearer",
  insecure: false,
});
const path = "/api/bkn-project/v1/construction";
const project = clientForContext(ctx).project;
const item = project.forProject("project-1");
const draft = { round: 2, draft_revision: 9007199254740993n };
const json = (body: string, status = 200) =>
  new Response(body, { status, headers: { "content-type": "application/json" } });

function stub(...responses: Response[]) {
  const send = vi.fn(async (_url: URL, _init: RequestInit) => {
    const next = responses.shift();
    if (!next) throw new Error("Unexpected request");
    return next;
  });
  vi.stubGlobal("fetch", send);
  return send.mock.calls;
}

afterEach(() => vi.unstubAllGlobals());

it("lists, creates and configures a project using the construction resource", async () => {
  const calls = stub(
    json('{"entries":[],"total":0}'),
    json('{"id":"project-1","draft_revision":9007199254740993}', 201),
    json('{"id":"project-1"}'),
  );
  await expect(project.list({ keyword: "north sales", offset: 0 })).resolves.toEqual({
    entries: [],
    total: 0,
  });
  const created = await project.create({ name: "Sales", network_name: "Sales network" });
  expect(created.draft_revision).toBe(draft.draft_revision);
  await item.configure({ goal: "Review sales", config: { tables: [], files: [] } });

  expect(calls.map(([url, init]) => [url.pathname, init.method])).toEqual([
    [`${path}/projects`, "GET"],
    [`${path}/projects`, "POST"],
    [`${path}/projects/project-1/configuration`, "PUT"],
  ]);
  expect(calls[0]?.[0].searchParams.get("keyword")).toBe("north sales");
  expect(calls[0]?.[0].searchParams.get("offset")).toBe("0");
  expect(new Headers(calls[0]?.[1].headers).get("authorization")).toBe("Bearer test-bearer");
  expect(calls[2]?.[1].body).toBe('{"goal":"Review sales","config":{"tables":[],"files":[]}}');
});

it("uses the correct revision field for workflow and pinned file construction", async () => {
  const calls = stub(
    json('{"id":"workflow-1","status":"running"}', 202),
    json('{"workflow":null}'),
    json('{"id":"project-1"}', 202),
    json('{"file_id":9007199254740993}'),
  );
  const file = { base_id: 5n, file_id: 9007199254740993n, content_version_id: "37" };
  await item.startWorkflow({ ...draft, file_refs: [file], table_ids: [] });
  await expect(item.getWorkflow()).resolves.toEqual({ workflow: null });
  await item.buildFileModel({ ...file, round: 2, revision: draft.draft_revision });
  await expect(item.getFileConcepts(file)).resolves.toEqual({ file_id: file.file_id });

  expect(calls.map(([url, init]) => [url.pathname, init.method])).toEqual([
    [`${path}/projects/project-1/workflow`, "POST"],
    [`${path}/projects/project-1/workflow`, "GET"],
    [`${path}/projects/project-1/file-model`, "POST"],
    [`${path}/projects/project-1/file-concepts/5/9007199254740993/37`, "GET"],
  ]);
  expect(calls[0]?.[1].body).toContain('"draft_revision":9007199254740993');
  expect(calls[2]?.[1].body).toContain('"revision":9007199254740993');
  expect(calls[2]?.[1].body).not.toContain("draft_revision");
});

it("keeps validation and publication separate and only retries on request", async () => {
  const calls = stub(
    json("{}"),
    json("{}", 202),
    json('{"result":"failed","can_publish":true,"can_retry_publish":false}'),
    json('{"error_code":"delivery_publish_pending","code":"delivery_publish_pending"}', 409),
    json('{"version":2,"label":"Reviewed"}', 201),
  );
  await item.generateValidationSets({ ...draft, keys: ["data"] });
  await item.runValidationSets({ ...draft, keys: ["data"] });
  await expect(item.getDelivery()).resolves.toMatchObject({ result: "failed", can_publish: true });
  await expect(item.publish({ ...draft, notes: "Reviewed data warnings" })).rejects.toMatchObject({
    status: 409,
  });
  expect(calls).toHaveLength(4);
  await expect(item.retryPublication(draft.round)).resolves.toEqual({
    version: 2,
    label: "Reviewed",
  });
  expect(calls[3]?.[1].body).toContain('"draft_revision":9007199254740993');
  expect(calls[4]?.[0].pathname).toBe(`${path}/projects/project-1/delivery/publish/retry`);
  expect(calls[4]?.[0].searchParams.get("round")).toBe("2");
  expect(calls[4]?.[1].body).toBeUndefined();
});

it("requires explicit deletion and preserves conversation identifiers and revisions", async () => {
  const calls = stub(
    json('{"id":"run?draft","revision":1,"turns":[]}'),
    new Response(null, { status: 204 }),
  );
  const turns = [{ role: "user", text: "Show the current revision" }] as const;
  await item.saveConversation("run?draft", { revision: 0, turns: [...turns] });
  await expect(item.delete("Sales")).resolves.toBeUndefined();
  expect(calls[0]?.[0].pathname).toBe(
    `${path}/projects/project-1/assistant/conversations/run%3Fdraft`,
  );
  expect(calls[0]?.[1].method).toBe("PUT");
  expect(calls[1]?.[1].method).toBe("DELETE");
  expect(calls[1]?.[1].body).toBe('{"name":"Sales"}');
  expect(() => project.forProject("..")).toThrow("valid identifier");
});
