// Copyright (c) 2026 OpenBKN. All rights reserved.
// Licensed under the Apache License, Version 2.0. See the LICENSE file in the project root.

import type { RequestContext } from "../types.js";
import { HttpError, InputError } from "../utils/errors.js";
import { parseBigIntJSON, stringifyBigIntJSON } from "../utils/json-bigint.js";
import { authFetch } from "./auth-fetch.js";
import { buildHeaders } from "./headers.js";
import { type RequestInitEx, request } from "./http.js";
import { tlsFetch } from "./tls.js";
import { ensureCompatible } from "./version-check.js";

const BASE = "/api/bkn-project/v1/construction";

export function projectSegment(value: string | number | bigint): string {
  const text = String(value);
  if (!text.trim() || text === "." || text === "..") {
    throw new InputError("A valid identifier is required.");
  }
  if (typeof value === "number" && !Number.isSafeInteger(value)) {
    throw new InputError(
      "Use a bigint or a decimal string for an identifier outside the safe integer range.",
    );
  }
  return encodeURIComponent(text);
}

export function constructionRequest<T>(
  ctx: RequestContext,
  path: string,
  options: RequestInitEx = {},
): Promise<T> {
  return request<T>(ctx, BASE + path, { ...options, responseParser: parseBigIntJSON });
}

export interface ConstructionAssistantEvent {
  event: string;
  data: Record<string, unknown>;
}

export interface ConstructionAssistantStreamOptions {
  signal?: AbortSignal;
  timeoutMs?: number;
  onEvent?: (event: ConstructionAssistantEvent) => void;
}

export interface ConstructionAssistantExecutionInput {
  conversation_id?: string;
  client_request_id: string;
  message: string;
  model_id?: string;
  section?: string;
}

/** Follow the project's SSE execution through its terminal event. */
export async function streamConstructionAssistant(
  ctx: RequestContext,
  path: string,
  body: ConstructionAssistantExecutionInput,
  options: ConstructionAssistantStreamOptions = {},
): Promise<{ conversation_id: string; answer: string }> {
  const url = new URL(ctx.baseUrl + BASE + path);
  await ensureCompatible(ctx, url);
  const timeout = options.timeoutMs ?? 250_000;
  const deadline = new AbortController();
  const timer = setTimeout(
    () => deadline.abort(new DOMException("Project assistant timed out", "TimeoutError")),
    timeout,
  );
  const signal = options.signal
    ? AbortSignal.any([options.signal, deadline.signal])
    : deadline.signal;
  try {
    signal.throwIfAborted();
    const response = await authFetch(ctx, () =>
      tlsFetch(
        ctx,
        url,
        {
          method: "POST",
          headers: buildHeaders(ctx, {
            "content-type": "application/json",
            accept: "text/event-stream",
          }),
          body: stringifyBigIntJSON(body),
          signal,
        },
        timeout,
      ),
    );
    if (!response.ok)
      throw new HttpError(response.status, response.statusText, await response.text());
    // A resumed conversation keeps its requested ID. Browser transports may
    // hide the custom response header even when the server sends it.
    const conversationId =
      response.headers.get("X-Assistant-Conversation-ID") || body.conversation_id;
    if (!response.body || !response.headers.get("content-type")?.includes("text/event-stream")) {
      throw new Error("Expected a project assistant event stream.");
    }
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let answer: string | undefined;
    let completed = false;
    const consume = (frame: string) => {
      const lines = frame.split(/\r?\n/);
      const event = lines
        .find((line) => line.startsWith("event:"))
        ?.slice(6)
        .trim();
      const text = lines
        .filter((line) => line.startsWith("data:"))
        .map((line) => line.slice(5).trimStart())
        .join("\n");
      if (!event || !text) return;
      const data = parseBigIntJSON(text) as Record<string, unknown>;
      options.onEvent?.({ event, data });
      if (event === "result" && data.content && typeof data.content === "object") {
        const content = data.content as { answer?: unknown };
        if (typeof content.answer === "string") answer = content.answer;
      }
      if (event === "terminal") {
        const error = data.error as { detail?: string; code?: string } | undefined;
        if (data.status !== "succeeded")
          throw new Error(error?.detail || error?.code || "Project assistant execution failed.");
        completed = true;
      }
    };
    try {
      while (!completed) {
        signal.throwIfAborted();
        const { done, value } = await reader.read();
        buffer += decoder.decode(value, { stream: !done });
        const frames = buffer.split(/\r?\n\r?\n/);
        buffer = frames.pop() ?? "";
        for (const frame of frames) consume(frame);
        if (done) {
          if (buffer.trim()) consume(buffer);
          break;
        }
      }
    } finally {
      await reader.cancel().catch(() => {});
      reader.releaseLock();
    }
    if (!completed || answer === undefined) {
      throw new Error("Project assistant stream ended before the answer was saved.");
    }
    if (!conversationId) {
      throw new Error(
        "Project assistant completed, but the response did not expose its conversation ID.",
      );
    }
    return { conversation_id: conversationId, answer };
  } finally {
    clearTimeout(timer);
  }
}
