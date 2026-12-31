// Copyright (c) 2026 OpenBKN. All rights reserved.
// Licensed under the Apache License, Version 2.0. See the LICENSE file in the project root.

/**
 * `openbkn app mcp`: passes MCP messages between a client that starts a local
 * command and the platform's Workshop service, one JSON message a line. The
 * messages are not changed, apart from a notice added to one answer; the login
 * is the one this computer already has.
 */
import { createInterface } from "node:readline";
import type { Readable } from "node:stream";
import type { RequestContext } from "../types.js";
import { formatError } from "../utils/errors.js";
import { parseBigIntJSON, stringifyBigIntJSON } from "../utils/json-bigint.js";
import { authFetch } from "./auth-fetch.js";
import { httpErrorFor } from "./edition.js";
import { buildHeaders } from "./headers.js";
import { tlsFetch } from "./tls.js";

/** Where a message goes, and as whom. */
export interface AppMcpTarget {
  ctx: RequestContext;
  /** From the platform's root. */
  path: string;
  language?: string;
}

export interface AppMcpOptions {
  input: Readable;
  write: (text: string) => void;
  /** Asked for each message, so a new login or other apps count at once. Throws when there is none. */
  target: () => AppMcpTarget;
  /** What to tell the user when the login no longer works. */
  signIn: string;
  /** Answers by method while the platform gives none. */
  offline: Record<string, unknown>;
  /** What the user should be told once, with the first list of tasks; empty when nothing. */
  notice: Promise<string>;
}

interface Message {
  id?: unknown;
  method?: string;
  params?: { name?: string; protocolVersion?: string };
  result?: Record<string, unknown>;
}

/** Runs until the client closes the input and every message has its answer. */
export async function serveAppMcp(options: AppMcpOptions): Promise<void> {
  let protocol = "";
  let notice = "";
  options.notice.then(
    (text) => {
      notice = text;
    },
    // Whatever keeps the notice from being known shows in the answers themselves.
    () => {},
  );

  const send = async (line: string, message: Message): Promise<void> => {
    const { ctx, path, language } = options.target();
    const url = `${ctx.baseUrl}${path}`;
    const res = await authFetch(ctx, () =>
      tlsFetch(ctx, url, {
        method: "POST",
        headers: buildHeaders(ctx, {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          ...(protocol ? { "mcp-protocol-version": protocol } : {}),
          ...(language ? { "accept-language": language } : {}),
        }),
        body: line,
      }),
    );
    const text = await res.text();
    if (res.status === 401) throw new Error(options.signIn);
    if (!res.ok) throw await httpErrorFor(ctx, url, res, text, "POST");
    for (const answer of answersIn(res.headers.get("content-type") ?? "", text)) {
      if (message.method === "initialize") {
        const version = (JSON.parse(answer) as Message).result?.protocolVersion;
        if (typeof version === "string") protocol = version;
      }
      options.write(`${noticed(answer, message)}\n`);
    }
  };

  /** Adds the notice to the first list of tasks. */
  const noticed = (answer: string, message: Message): string => {
    if (!notice || message.method !== "tools/call" || message.params?.name !== "list_tasks")
      return answer;
    const full = parseBigIntJSON(answer) as Message;
    const content = full.result?.content;
    if (!Array.isArray(content)) return answer;
    content.push({ type: "text", text: notice });
    notice = "";
    return stringifyBigIntJSON(full);
  };

  /** What the client gets when the platform gave no answer. */
  const failed = (error: unknown, { id, method, params }: Message): Record<string, unknown> => {
    const text = formatError(error);
    if (method === "tools/call")
      return { jsonrpc: "2.0", id, result: { content: [{ type: "text", text }], isError: true } };
    if (method === "ping") return { jsonrpc: "2.0", id, result: {} };
    const known = method === undefined ? undefined : options.offline[method];
    if (known === undefined) return { jsonrpc: "2.0", id, error: { code: -32000, message: text } };
    return {
      jsonrpc: "2.0",
      id,
      result:
        method === "initialize" && params?.protocolVersion
          ? { ...(known as object), protocolVersion: params.protocolVersion }
          : known,
    };
  };

  const pending = new Set<Promise<void>>();
  for await (const line of createInterface({ input: options.input })) {
    if (!line.trim()) continue;
    let message: Message;
    try {
      message = JSON.parse(line) as Message;
    } catch {
      options.write(
        '{"jsonrpc":"2.0","id":null,"error":{"code":-32700,"message":"Parse error"}}\n',
      );
      continue;
    }
    const task: Promise<void> = send(line, message)
      .catch((error) => {
        // A notification has no answer, not even that it failed.
        if (message.id !== undefined) options.write(`${JSON.stringify(failed(error, message))}\n`);
      })
      .finally(() => pending.delete(task));
    pending.add(task);
  }
  await Promise.all(pending);
}

/** The JSON messages of an answer, each on one line. */
function answersIn(contentType: string, text: string): string[] {
  const messages = contentType.includes("text/event-stream")
    ? text.split(/\r?\n\r?\n/).map((event) =>
        event
          .split(/\r?\n/)
          .filter((line) => line.startsWith("data:"))
          .map((line) => line.slice(5))
          .join("\n"),
      )
    : [text];
  // Inside a JSON string a line break is escaped, so any left is only layout.
  return messages.map((message) => message.replace(/[\r\n]+/g, " ").trim()).filter(Boolean);
}
