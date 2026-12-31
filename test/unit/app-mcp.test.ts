// Copyright (c) 2026 OpenBKN. All rights reserved.
// Licensed under the Apache License, Version 2.0. See the LICENSE file in the project root.

import { Readable } from "node:stream";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type AppMcpOptions, serveAppMcp } from "../../src/api/app-mcp.js";
import { markVersionCompatibleForTest } from "../../src/api/version-check.js";
import type { RequestContext } from "../../src/types.js";

const ctx: RequestContext = {
  baseUrl: "https://apps.example.com",
  token: "tok",
  insecure: false,
  retry: false,
};
markVersionCompatibleForTest(ctx);

const reply = (body: unknown, init: ResponseInit = {}) =>
  new Response(typeof body === "string" ? body : JSON.stringify(body), {
    headers: { "content-type": "application/json" },
    ...init,
  });

/** Runs the relay over these messages; `answers` are the platform's, in order. */
async function relay(
  messages: (object | string)[],
  answers: (Response | Error)[],
  options: Partial<AppMcpOptions> = {},
) {
  const fetch = vi.fn(async (_url: string | URL, _init?: RequestInit) => {
    const next = answers.shift();
    if (!next || next instanceof Error) throw next ?? new Error("no answer prepared");
    return next;
  });
  vi.stubGlobal("fetch", fetch);
  const written: string[] = [];
  // One at a time, as a client that waits for each answer.
  async function* lines() {
    for (const message of messages) {
      yield `${typeof message === "string" ? message : JSON.stringify(message)}\n`;
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
  }
  await serveAppMcp({
    input: Readable.from(lines()),
    write: (text) => written.push(text),
    target: () => ({ ctx, path: "/api/workshop/v1/mcp?app=a1" }),
    signIn: "Sign in again.",
    offline: {},
    notice: Promise.resolve(""),
    ...options,
  });
  expect(written.every((text) => text.endsWith("\n") && !text.slice(0, -1).includes("\n"))).toBe(
    true,
  );
  return { fetch, answers: written.map((text) => JSON.parse(text)), written };
}

const call = (id: number, name = "list_tasks") => ({
  jsonrpc: "2.0",
  id,
  method: "tools/call",
  params: { name, arguments: {} },
});
const text = (id: number, value: string) => ({
  jsonrpc: "2.0",
  id,
  result: { content: [{ type: "text", text: value }] },
});

afterEach(() => vi.unstubAllGlobals());

describe("the relay behind `openbkn app mcp`", () => {
  it("passes a message on as the signed-in user, and the answer back", async () => {
    const { fetch, answers } = await relay([call(1)], [reply(text(1, "ok"))], {
      target: () => ({ ctx, path: "/api/workshop/v1/mcp?app=a1", language: "en-US" }),
    });
    const [url, init] = fetch.mock.calls[0] ?? [];
    const headers = new Headers(init?.headers);
    expect(String(url)).toBe("https://apps.example.com/api/workshop/v1/mcp?app=a1");
    expect(headers.get("authorization")).toBe("Bearer tok");
    expect(headers.get("accept-language")).toBe("en-US");
    expect(headers.has("mcp-protocol-version")).toBe(false);
    expect(JSON.parse(String(init?.body))).toEqual(call(1));
    expect(answers).toEqual([text(1, "ok")]);
  });

  it("names the agreed protocol version from then on", async () => {
    const { fetch } = await relay(
      [{ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }, call(2)],
      [
        reply({ jsonrpc: "2.0", id: 1, result: { protocolVersion: "2025-06-18" } }),
        reply(text(2, "ok")),
      ],
    );
    const second = new Headers(fetch.mock.calls[1]?.[1]?.headers);
    expect(second.get("mcp-protocol-version")).toBe("2025-06-18");
  });

  it("reads an answer sent as events, and writes nothing for a notification", async () => {
    const pretty = JSON.stringify(text(1, "a\nb"), null, 2).replace(/^/gm, "data: ");
    const { answers } = await relay(
      [call(1), { jsonrpc: "2.0", method: "notifications/initialized" }],
      [
        reply(`event: message\n${pretty}\n\n`, {
          headers: { "content-type": "text/event-stream" },
        }),
        new Response(null, { status: 202 }),
      ],
    );
    expect(answers).toEqual([text(1, "a\nb")]);
  });

  it("tells the Agent that the login has expired, in the answer to the tool", async () => {
    const { answers } = await relay([call(1)], [reply({}, { status: 401 })]);
    expect(answers).toEqual([
      {
        jsonrpc: "2.0",
        id: 1,
        result: { content: [{ type: "text", text: "Sign in again." }], isError: true },
      },
    ]);
  });

  it("still starts without the platform, from what it answered when connecting", async () => {
    const { answers } = await relay(
      [
        { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2099-01-01" } },
        { jsonrpc: "2.0", id: 2, method: "tools/list" },
        { jsonrpc: "2.0", id: 3, method: "ping" },
        { jsonrpc: "2.0", id: 4, method: "resources/list" },
        { jsonrpc: "2.0", method: "notifications/initialized" },
      ],
      [],
      {
        offline: {
          initialize: { protocolVersion: "2025-06-18", serverInfo: { name: "w" } },
          "tools/list": { tools: [{ name: "list_tasks" }] },
        },
      },
    );
    expect(answers.map((answer) => answer.result)).toEqual([
      { protocolVersion: "2099-01-01", serverInfo: { name: "w" } },
      { tools: [{ name: "list_tasks" }] },
      {},
      undefined,
    ]);
    expect(answers[3].error.code).toBe(-32000);
  });

  it("says why when nobody is connected any more", async () => {
    const { answers, fetch } = await relay([call(1)], [], {
      target: () => {
        throw new Error("No apps are connected.");
      },
    });
    expect(fetch).not.toHaveBeenCalled();
    expect(answers[0].result).toEqual({
      content: [{ type: "text", text: "No apps are connected." }],
      isError: true,
    });
  });

  it("adds what has changed to the first list of tasks only", async () => {
    const { written } = await relay(
      [call(1, "get_task"), call(2), call(3)],
      [
        reply(text(1, "task")),
        // A number JavaScript cannot hold must survive the change.
        reply('{"jsonrpc":"2.0","id":2,"result":{"content":[],"n":12345678901234567890}}'),
        reply(text(3, "tasks")),
      ],
      { notice: Promise.resolve("The apps have changed.") },
    );
    expect(written.map((line) => line.includes("The apps have changed."))).toEqual([
      false,
      true,
      false,
    ]);
    expect(written[1]).toContain("12345678901234567890");
  });

  it("answers a line that is not JSON, and goes on", async () => {
    const { answers } = await relay(["{oops", call(1)], [reply(text(1, "ok"))]);
    expect(answers[0]).toMatchObject({ id: null, error: { code: -32700 } });
    expect(answers[1]).toEqual(text(1, "ok"));
  });
});
