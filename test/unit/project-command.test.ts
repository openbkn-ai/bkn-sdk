// Copyright (c) 2026 OpenBKN. All rights reserved.
// Licensed under the Apache License, Version 2.0. See the LICENSE file in the project root.

import { Command } from "commander";
import { afterEach, expect, it, vi } from "vitest";
import { clientForContext } from "../../src/client.js";
import { projectCommand } from "../../src/commands/project.js";
import type { RequestContext } from "../../src/types.js";
import { verifiedContext } from "../setup/verified-context.js";

vi.mock("../../src/commands/_shared.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/commands/_shared.js")>()),
  clientFrom: () =>
    clientForContext(
      verifiedContext<RequestContext>({
        baseUrl: "https://example.test",
        token: "test-bearer",
        insecure: false,
      }),
    ),
}));

const file = '{"base_id":5,"file_id":9007199254740993,"content_version_id":"37"}';
const other = '{"base_id":5,"file_id":10,"content_version_id":"11"}';
const body = (files: string) => `{"round":1,"draft_revision":0,"file_refs":[${files}]}`;
const source = `{"round":1,"draft_revision":0,"config":{"files":[${file},${other}]}}`;

function run(action: string, json: string) {
  return new Command()
    .exitOverride()
    .addCommand(projectCommand())
    .parseAsync(["project", action, "p", "--body", json], { from: "user" });
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("submits exactly the selected revision and preserves a large file ID", async () => {
  vi.spyOn(process.stdout, "write").mockImplementation(() => true);
  const send = vi.fn(
    async (_url: URL, init: RequestInit) =>
      new Response(init.method === "GET" ? source : '{"id":"job"}', { status: 200 }),
  );
  vi.stubGlobal("fetch", send);
  await run("build", body(file));
  expect(send.mock.calls).toHaveLength(2);
  expect(String(send.mock.calls[1]?.[0])).toBe(
    "https://example.test/api/bkn-project/v1/construction/projects/p/workflow/scoped",
  );
  expect(send.mock.calls[1]?.[1].body).toBe(body(file));
});

it("passes explicit model limits to a scoped workflow", async () => {
  vi.spyOn(process.stdout, "write").mockImplementation(() => true);
  const send = vi.fn(
    async (_url: URL, init: RequestInit) =>
      new Response(init.method === "GET" ? source : '{"id":"job"}'),
  );
  vi.stubGlobal("fetch", send);
  const input = {
    ...JSON.parse(body(other)),
    model_budget: { max_agent_tasks: 12, max_tokens: 80000 },
  };
  await run("build", JSON.stringify(input));
  expect(send.mock.calls[1]?.[1].body).toBe(JSON.stringify(input));
  await expect(
    run("build", JSON.stringify({ ...input, model_budget: { max_agent_tasks: -1 } })),
  ).rejects.toThrow("model_budget");
  expect(send).toHaveBeenCalledTimes(2);
});

it("stops the supplied workflow execution without substituting a task ID", async () => {
  vi.spyOn(process.stdout, "write").mockImplementation(() => true);
  const send = vi.fn(async (_url: URL, _init: RequestInit) => new Response("{}"));
  vi.stubGlobal("fetch", send);
  await new Command()
    .exitOverride()
    .addCommand(projectCommand())
    .parseAsync(["project", "stop", "p", "current-execution"], { from: "user" });
  expect(send.mock.calls).toHaveLength(1);
  expect(String(send.mock.calls[0]?.[0])).toContain("/projects/p/workflow/stop");
  expect(send.mock.calls[0]?.[1].body).toBe('{"workflow_id":"current-execution"}');
});

it("keeps both requested validation dimensions and the exact draft revision", async () => {
  vi.spyOn(process.stdout, "write").mockImplementation(() => true);
  const send = vi.fn(async (_url: URL, _init: RequestInit) => new Response("{}"));
  vi.stubGlobal("fetch", send);
  await new Command()
    .exitOverride()
    .addCommand(projectCommand())
    .parseAsync(
      [
        "project",
        "validate",
        "p",
        "--round",
        "1",
        "--draft-revision",
        "9007199254740993",
        "--run",
        "--dimension",
        "definition",
        "data",
      ],
      { from: "user" },
    );
  expect(String(send.mock.calls[0]?.[0])).toContain("/delivery/dimensions/run");
  expect(send.mock.calls[0]?.[1].body).toBe(
    '{"round":1,"draft_revision":9007199254740993,"keys":["definition","data"]}',
  );
});

it.each(["task-items", "records", "links"])(
  "sends an explicit zero offset for %s",
  async (action) => {
    vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    const send = vi.fn(async (_url: URL) => new Response("{}"));
    vi.stubGlobal("fetch", send);
    await new Command()
      .exitOverride()
      .addCommand(projectCommand())
      .parseAsync(["project", action, "p", "id", "--offset", "0"], { from: "user" });
    expect(send).toHaveBeenCalledTimes(1);
    expect(new URL(send.mock.calls[0]![0]).searchParams.get("offset")).toBe("0");
  },
);

it.each(["-1", "1.5", "1e2", "9007199254740992"])(
  "rejects invalid offset %s before requesting records",
  async (offset) => {
    const send = vi.fn();
    vi.stubGlobal("fetch", send);
    await expect(
      new Command()
        .exitOverride()
        .addCommand(projectCommand())
        .parseAsync(["project", "records", "p", "id", "--offset", offset], { from: "user" }),
    ).rejects.toThrow("--offset");
    expect(send).not.toHaveBeenCalled();
  },
);

it("submits only the selected revisions for concept extraction", async () => {
  vi.spyOn(process.stdout, "write").mockImplementation(() => true);
  const send = vi.fn(
    async (_url: URL, init: RequestInit) =>
      new Response(init.method === "GET" ? source : '{"id":"job"}'),
  );
  vi.stubGlobal("fetch", send);
  await run("extract", body(file));
  expect(send).toHaveBeenCalledTimes(2);
  expect(String(send.mock.calls[1]?.[0])).toBe(
    "https://example.test/api/bkn-project/v1/construction/projects/p/workflow",
  );
  expect(send.mock.calls[1]?.[1].body).toBe(
    `{"round":1,"draft_revision":0,"file_refs":[${file}],"file_extraction":"concepts"}`,
  );
});

it("refuses empty, duplicate or stale selections without submitting a task", async () => {
  const send = vi.fn(async () => new Response(source));
  vi.stubGlobal("fetch", send);
  await expect(run("build", body(""))).rejects.toThrow("file_refs");
  await expect(run("extract", body(`${file},${file}`))).rejects.toThrow("once");
  expect(send).not.toHaveBeenCalled();
  await expect(run("build", body(file.replace("37", "38")))).rejects.toThrow("revision");
  expect(send).toHaveBeenCalledTimes(1);
  await expect(run("build", body(file).replace('"round":1', '"round":2'))).rejects.toThrow(
    "project changed",
  );
  expect(send).toHaveBeenCalledTimes(2);
});
