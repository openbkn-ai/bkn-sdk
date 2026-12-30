// Copyright (c) 2026 OpenBKN. All rights reserved.
// Licensed under the Apache License, Version 2.0. See the LICENSE file in the project root.

/** What `modelling-contract.test.ts` cannot see: values, answers and refusals. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { buildProgram } from "../../src/cli-program.js";
import { DraftRunError } from "../../src/index.js";
import { kn } from "../../src/resources/knowledge-networks.js";
import type { RequestContext } from "../../src/types.js";
import { verifiedContext } from "../setup/verified-context.js";

type Body = Record<string, unknown>;
type Sent = { method: string; path: string; query: object; headers: Headers; body: Body };

function stub(answer: (request: Sent) => Response = () => Response.json({ entries: [] })) {
  const sent: Sent[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: URL | string, init: RequestInit = {}) => {
      const url = new URL(String(input));
      const request = {
        method: init.method ?? "GET",
        path: url.pathname,
        query: Object.fromEntries(url.searchParams),
        headers: new Headers(init.headers),
        body: init.body ? JSON.parse(String(init.body)) : undefined,
      };
      sent.push(request);
      return answer(request);
    }),
  );
  return sent;
}

const stream = (...events: Array<[string, unknown]>) =>
  new Response(
    `: heartbeat\n\n${events.map(([name, data]) => `event: ${name}\ndata: ${JSON.stringify(data)}\n\n`).join("")}`,
    { headers: { "content-type": "text/event-stream" } },
  );
const proposed = () =>
  stream(
    ["meta", { run_id: "run", thread_id: "thread" }],
    ["proposal", { content: { title: "Late orders" } }],
    ["terminal", { status: "succeeded" }],
  );

const api = () =>
  kn(
    verifiedContext<RequestContext>({
      baseUrl: "https://example.test",
      token: "t",
      insecure: false,
    }),
  );

async function run(...args: string[]) {
  const output = vi.spyOn(process.stdout, "write").mockReset();
  output.mockReturnValue(true);
  vi.stubEnv("BKN_SKIP_VERSION_CHECK", "1");
  const global = ["--base-url", "https://example.test", "--token", "t", "--json"];
  await buildProgram().parseAsync([...global, "bkn", ...args], { from: "user" });
  return JSON.parse(output.mock.calls.map(([chunk]) => String(chunk)).join(""));
}

afterEach(() => {
  process.exitCode = undefined;
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("kn.drafting", () => {
  it("returns the proposal and names the network in the scope", async () => {
    const sent = stub(proposed);
    const drafted = await api()
      .drafting("kn")
      .handlingInputs({
        scope: { action_type_id: "at" },
        event: {},
        event_class: {},
        subject: {},
        inputs: [],
      });
    expect(drafted).toEqual({
      run_id: "run",
      thread_id: "thread",
      proposal: { title: "Late orders" },
    });
    expect(sent[0]?.body.scope).toEqual({ action_type_id: "at", kn_id: "kn" });
    expect(sent[0]?.body.client_request_id).toMatch(/^[0-9a-f-]{36}$/);
  });

  it("keeps the request id of the caller, so a repeat finds its run", async () => {
    const sent = stub(proposed);
    await api()
      .drafting("kn")
      .businessKnowledge({ task: "suggest_rule", text: "x", client_request_id: "mine" });
    expect(sent[0]?.body).toMatchObject({ client_request_id: "mine", message: "suggest_rule" });
  });

  it("says why a run failed", async () => {
    stub(() =>
      stream(
        ["meta", { run_id: "run" }],
        [
          "terminal",
          { status: "failed", error: { code: "MODEL_UNAVAILABLE", detail: "no model" } },
        ],
      ),
    );
    const failure = await api()
      .drafting("kn")
      .businessKnowledge({ task: "suggest_rule", text: "x" })
      .catch((error) => error);
    expect(failure).toBeInstanceOf(DraftRunError);
    expect(failure).toMatchObject({ runId: "run", code: "MODEL_UNAVAILABLE" });
    expect(failure.message).toContain("no model");
  });

  it("does not take a stream that stopped early for an answer", async () => {
    stub(() => stream(["meta", { run_id: "run" }], ["proposal", { content: {} }]));
    await expect(
      api().drafting("kn").businessKnowledge({ task: "suggest_rule", text: "x" }),
    ).rejects.toThrow("interrupted");
  });
});

describe("writes to a draft", () => {
  it("send the revisions they were based on", async () => {
    const sent = stub();
    const draft = { branch: "draft", ifMatch: 3 };
    await api().objectTypeUpdate("kn", "ot", {}, draft);
    await api().objectTypeDelete("kn", "ot", { ...draft, expectedDraftRevision: 7 });
    expect(sent.map((request) => request.headers.get("if-match"))).toEqual(["3", "3"]);
    expect(sent[1]?.query).toEqual({ branch: "draft", expected_draft_revision: "7" });
  });

  it("send none when the caller gave none, and leave the refusal to the platform", async () => {
    const sent = stub();
    await api().objectTypeUpdate("kn", "ot", {});
    expect(sent[0]?.headers.has("if-match")).toBe(false);
    expect(sent[0]?.query).toEqual({});
  });

  it("refuse an empty revision before sending", async () => {
    const sent = stub();
    await expect(async () =>
      api().objectTypeUpdate("kn", "ot", {}, { branch: "draft", ifMatch: " " }),
    ).rejects.toThrow("revision is required");
    expect(sent).toEqual([]);
  });
});

describe("reads of a version", () => {
  it("name either the version or the branch", async () => {
    const sent = stub();
    await expect(
      run("object-type", "list", "kn", "--kn-version", "draft", "--branch", "main"),
    ).rejects.toThrow("cannot be combined");
    expect(sent).toEqual([]);
  });
});

describe("background operations", () => {
  it("need a key to ask for later", async () => {
    const sent = stub();
    await expect(run("version", "enable", "kn", "--background")).rejects.toThrow("idempotency key");
    expect(sent).toEqual([]);
  });

  it("ask the platform not to hold the connection", async () => {
    const sent = stub(() => Response.json({ status: "running" }));
    expect(await run("version", "enable", "kn", "--background", "--idempotency-key", "k")).toEqual({
      status: "running",
    });
    expect(sent[0]?.headers.get("prefer")).toBe("respond-async");
    await run("version", "enable", "kn");
    expect(sent[1]?.headers.has("prefer")).toBe(false);
  });
});

describe("commands", () => {
  it("fail when a validation finds the definitions invalid", async () => {
    stub(() => Response.json({ valid: false, detail: "missing object type" }));
    const verdict = await run("relation-type", "validate", "kn", "--body", '{"entries":[]}');
    expect(verdict).toEqual({ valid: false, detail: "missing object type" });
    expect(process.exitCode).toBe(1);
  });

  it("refuse a text that is longer than one run takes", async () => {
    const sent = stub();
    await expect(
      run("business-rule", "extract", "kn", "--text", "x".repeat(20_001)),
    ).rejects.toThrow("20001 characters");
    await expect(run("business-term", "extract", "kn")).rejects.toThrow("--text-file");
    expect(sent).toEqual([]);
  });

  it("offer a rule only the kinds that its candidates allow", async () => {
    const sent = stub(({ method }) =>
      method === "GET" ? Response.json({ text: "Late after 3 days." }) : proposed(),
    );
    await run("business-rule", "convert", "kn", "r");
    await run("business-rule", "convert", "kn", "r", "--body", '{"objects":[{"id":"ot"}]}');
    await run("business-rule", "convert", "kn", "r", "--kinds", "metric");
    const drafts = sent.filter((request) => request.method === "POST").map(({ body }) => body);
    expect(drafts[0]).toMatchObject({ task: "convert_rule", text: "Late after 3 days." });
    expect(drafts.map((body) => body?.allowed_kinds)).toEqual([
      ["action_policy"],
      ["logic_property", "metric", "action_policy", "action_type"],
      ["metric"],
    ]);
  });

  it("turn the review of rules on and off", async () => {
    const sent = stub();
    await run("business-rule", "set-review", "kn", "on");
    await run("business-rule", "set-review", "kn", "off");
    expect(sent.map(({ body }) => body)).toEqual([{ rule_review: true }, { rule_review: false }]);
    await expect(run("business-rule", "set-review", "kn", "maybe")).rejects.toThrow("on | off");
  });

  it("need the object type that a target key belongs to", async () => {
    const sent = stub();
    await expect(run("action-log", "list", "kn", "--target-key", "1")).rejects.toThrow(
      "--object-type-id",
    );
    expect(sent).toEqual([]);
  });
});
