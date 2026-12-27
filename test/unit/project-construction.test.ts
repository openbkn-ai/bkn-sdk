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

it("reads scoped original blocks with a precise file identity and Unicode offset", async () => {
  const calls = stub(json('{"entries":[],"next_offset":73}'));
  const file = { base_id: 5n, file_id: 9007199254740993n, content_version_id: "37" };
  await expect(
    item.getFileText(file, { block_ids: ["p1b1", "p1b2"], offset: 0, limit: 72 }),
  ).resolves.toEqual({ entries: [], next_offset: 73 });
  const url = calls[0]![0];
  expect(url.pathname).toBe(`${path}/projects/project-1/file-text`);
  expect(Object.fromEntries(url.searchParams)).toEqual({
    base_id: "5",
    file_id: "9007199254740993",
    content_version_id: "37",
    block_ids: "p1b1,p1b2",
    offset: "0",
    limit: "72",
  });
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

it("submits explicit source selection to the scoped endpoint, and extracts concepts by workflow", async () => {
  const file = { base_id: 5n, file_id: 9007199254740993n, content_version_id: "37" };
  const calls = stub(
    json("{}"),
    json('{"round":2,"draft_revision":9007199254740993}'),
    json("{}"),
    json("{}"),
  );
  await item.startScopedWorkflow({ ...draft, table_ids: ["table-1"], file_refs: [file] });
  await item.extractFileConcepts(file);
  await item.stopWorkflow("workflow-1");
  await expect(item.suggestFilePurposes(file)).rejects.toThrow("retired");
  expect(calls.map(([url, init]) => [url.pathname, init.method])).toEqual([
    [`${path}/projects/project-1/workflow/scoped`, "POST"],
    [`${path}/projects/project-1`, "GET"],
    [`${path}/projects/project-1/workflow`, "POST"],
    [`${path}/projects/project-1/workflow/stop`, "POST"],
  ]);
  expect(calls[0]?.[1].body).toBe(
    '{"round":2,"draft_revision":9007199254740993,"table_ids":["table-1"],"file_refs":[{"base_id":5,"file_id":9007199254740993,"content_version_id":"37"}]}',
  );
  expect(calls[2]?.[1].body).toBe(
    '{"round":2,"draft_revision":9007199254740993,"file_refs":[{"base_id":5,"file_id":9007199254740993,"content_version_id":"37"}],"file_extraction":"concepts"}',
  );
});

it("uses the current task, issue, concept and confirmation routes", async () => {
  const calls = stub(...Array.from({ length: 12 }, () => json("{}")));
  await item.listTasks({ cursor: "next", has_problems: false });
  await item.getTask("task/1");
  await item.listTaskItems("task/1", { offset: 0, limit: 5 });
  await item.applyIssueAction("issue-1", {
    action: "retry_task",
    issue_revision: draft.draft_revision,
    request_key: "request-1",
  });
  await item.retryTask("task/1");
  await item.startSemanticUnderstandingBatch(["r1", "r2"]);
  await item.changeFilePurposes({
    files: [{ base_id: 1, file_id: 2 }],
    target_purpose: "guidance",
    updated_at: draft.draft_revision,
  });
  await item.saveConceptCorrections({
    revision: 0,
    corrections: [{ kind: "object", name: "Order", action: "confirm" }],
  });
  await item.undoConceptCorrection("object:a/b", draft.draft_revision);
  await item.unlockConcepts(0);
  await item.prepareAssistantPlan({
    conversation_id: "c",
    client_request_id: "r",
    operation: "workflow:build",
    scope_mode: "selected",
    table_ids: ["r1"],
  });
  await item.executeAssistantPlan("plan-1");
  const base = `${path}/projects/project-1`;
  expect(calls.map(([url, init]) => [url.pathname, init.method])).toEqual([
    [`${base}/tasks`, "GET"],
    [`${base}/tasks/task%2F1`, "GET"],
    [`${base}/tasks/task%2F1/items`, "GET"],
    [`${base}/issues/issue-1/actions`, "POST"],
    [`${base}/tasks/task%2F1/retry`, "POST"],
    [`${base}/semantic-understanding/batch`, "POST"],
    [`${base}/file-purposes`, "POST"],
    [`${base}/concept-corrections`, "POST"],
    [`${base}/concept-corrections/object%3Aa%2Fb`, "DELETE"],
    [`${base}/concept-lock`, "DELETE"],
    [`${base}/assistant/plans`, "POST"],
    [`${base}/assistant/plans/plan-1/execute`, "POST"],
  ]);
  expect(calls[0]?.[0].searchParams.get("has_problems")).toBe("false");
  expect(calls[3]?.[1].body).toContain('"issue_revision":9007199254740993');
  expect(calls[6]?.[1].body).toContain('"updated_at":9007199254740993');
  expect(calls[8]?.[0].searchParams.get("revision")).toBe("9007199254740993");
  expect(calls[9]?.[0].searchParams.get("revision")).toBe("0");
  expect(calls[11]?.[1].body).toBeUndefined();
});

it("consumes a project assistant SSE response only through a successful terminal event", async () => {
  const stream = (terminal: string) =>
    new Response(
      `event: token\ndata: {"content":"Hello"}\n\nevent: result\ndata: {"content":{"answer":"Hello"}}\n\n${terminal}`,
      { headers: { "content-type": "text/event-stream", "X-Assistant-Conversation-ID": "c-1" } },
    );
  const calls = stub(
    stream('event: terminal\ndata: {"status":"succeeded"}\n\n'),
    stream(
      'event: terminal\ndata: {"status":"failed","error":{"detail":"Answer could not be saved"}}\n\n',
    ),
    stream(""),
  );
  const body = { client_request_id: "r-1", message: "Hello" };
  const onEvent = vi.fn();
  await expect(item.startAssistantExecution(body, { onEvent })).resolves.toEqual({
    conversation_id: "c-1",
    answer: "Hello",
  });
  expect(onEvent.mock.calls.map(([event]) => event.event)).toEqual(["token", "result", "terminal"]);
  expect(calls[0]?.[0].pathname).toBe(`${path}/projects/project-1/assistant/executions`);
  expect(new Headers(calls[0]?.[1].headers).get("accept")).toBe("text/event-stream");
  await expect(item.startAssistantExecution(body)).rejects.toThrow("Answer could not be saved");
  await expect(item.startAssistantExecution(body)).rejects.toThrow("before the answer was saved");
});

it("uses the requested conversation ID when a resumed assistant stream hides the header", async () => {
  const stream = (conversationId?: string) =>
    new Response(
      'event: result\ndata: {"content":{"answer":"Saved"}}\n\nevent: terminal\ndata: {"status":"succeeded"}\n\n',
      {
        headers: {
          "content-type": "text/event-stream",
          ...(conversationId ? { "X-Assistant-Conversation-ID": conversationId } : {}),
        },
      },
    );
  const calls = stub(stream(), stream("server-id"), stream());
  const body = { client_request_id: "r-1", message: "Hello", conversation_id: "existing" };
  await expect(item.startAssistantExecution(body)).resolves.toEqual({
    conversation_id: "existing",
    answer: "Saved",
  });
  await expect(item.startAssistantExecution(body)).resolves.toEqual({
    conversation_id: "server-id",
    answer: "Saved",
  });
  await expect(
    item.startAssistantExecution({ client_request_id: "r-2", message: "Hello" }),
  ).rejects.toThrow("completed, but the response did not expose its conversation ID");
  expect(calls).toHaveLength(3);
});

it("exposes Workshop analyses using the published revision and copy contract", async () => {
  const workshop = clientForContext(ctx).workshop;
  const calls = stub(...Array.from({ length: 6 }, () => json("{}")));
  await workshop.listAnalyses({ kind: ["graph", "analysis"], scope: "mine" });
  await workshop.createAnalysis(
    "kn-1",
    { name: "Graph", kind: "graph", definition: {} },
    "create-1",
  );
  await workshop.getAnalysis("a-1", false);
  await workshop.updateAnalysis("a-1", { revision: 2, definition: {}, keep_hidden: ["hidden-1"] });
  await workshop.copyAnalysis("a-1", "Copy", "copy-1");
  await workshop.setAnalysisSharing("a-1", "");
  expect(calls.map(([url, init]) => [url.pathname, init.method])).toEqual([
    ["/api/workshop/v1/analyses", "GET"],
    ["/api/workshop/v1/kns/kn-1/analyses", "POST"],
    ["/api/workshop/v1/analyses/a-1", "GET"],
    ["/api/workshop/v1/analyses/a-1", "PUT"],
    ["/api/workshop/v1/analyses/a-1:copy", "POST"],
    ["/api/workshop/v1/analyses/a-1/sharing", "PUT"],
  ]);
  expect(calls[0]?.[0].searchParams.getAll("kind")).toEqual(["graph", "analysis"]);
  expect(calls[2]?.[0].searchParams.get("definition")).toBe("false");
  expect(calls[3]?.[1].body).toContain('"keep_hidden":["hidden-1"]');
  expect(new Headers(calls[4]?.[1].headers).get("idempotency-key")).toBe("copy-1");
  expect(calls[5]?.[1].body).toBe('{"managed_by":""}');
});

it("previews, inspects and undoes a reading of concept rows", async () => {
  const calls = stub(
    json('{"files":[]}'),
    json('{"object_id":"order","added":1,"changed":0,"removed":0,"records":[]}'),
    json('{"id":"project-1"}', 202),
    json('{"id":"workflow-1"}', 202),
  );
  const reextract = { concepts: ["order"], full_text: true };
  await expect(item.previewConceptReread(reextract)).resolves.toEqual({ files: [] });
  await item.getRecordChanges("order/a");
  await item.undoConceptReread({ round: 2, revision: draft.draft_revision, types: ["order"] });
  await item.startWorkflow({ ...draft, reextract });

  const base = `${path}/projects/project-1`;
  expect(calls.map(([url, init]) => [url.pathname, init.method])).toEqual([
    [`${base}/concept-rereads/preview`, "POST"],
    [`${base}/concept-rereads/order%2Fa`, "GET"],
    [`${base}/concept-rereads/undo`, "POST"],
    [`${base}/workflow`, "POST"],
  ]);
  expect(calls[0]?.[1].body).toBe('{"concepts":["order"],"full_text":true}');
  expect(calls[2]?.[1].body).toBe('{"round":2,"revision":9007199254740993,"types":["order"]}');
  expect(calls[3]?.[1].body).toContain('"reextract":{"concepts":["order"],"full_text":true}');
});

it("lists and edits extracted records and links with their own revision", async () => {
  const revision = 9007199254740993n;
  const calls = stub(
    json('{"records":[],"revision":9007199254740993}'),
    json('{"revision":9007199254740994}'),
    json('{"revision":9007199254740995}'),
    json('{"links":[],"revision":0}'),
    json('{"detail":{"edit":0,"reason":"link_taken"}}', 422),
  );
  const page = await item.listRecords("order", { q: "A&B", edited: false, offset: 0, limit: 200 });
  expect(page.revision).toBe(revision);
  await item.editRecords("order", {
    revision: page.revision,
    edits: [{ id: "r1", action: "edit", values: { name: "", city: null } }],
  });
  await item.editRecordProperty("order", { revision, action: "add", label: "City" });
  await item.listLinks("order_customer");
  await expect(
    item.editLinks("order_customer", {
      revision: 0,
      edits: [{ action: "add", source: "r1", target: "c1" }],
    }),
  ).rejects.toMatchObject({ status: 422 });

  const base = `${path}/projects/project-1`;
  expect(calls.map(([url, init]) => [url.pathname, init.method])).toEqual([
    [`${base}/records/order`, "GET"],
    [`${base}/records/order`, "POST"],
    [`${base}/records/order/properties`, "POST"],
    [`${base}/links/order_customer`, "GET"],
    [`${base}/links/order_customer`, "POST"],
  ]);
  expect(Object.fromEntries(calls[0]?.[0].searchParams ?? [])).toEqual({
    q: "A&B",
    edited: "false",
    offset: "0",
    limit: "200",
  });
  expect(calls[1]?.[1].body).toBe(
    '{"revision":9007199254740993,"edits":[{"id":"r1","action":"edit","values":{"name":"","city":null}}]}',
  );
});
