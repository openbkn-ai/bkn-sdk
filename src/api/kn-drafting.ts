// Copyright (c) 2026 OpenBKN. All rights reserved.
// Licensed under the Apache License, Version 2.0. See the LICENSE file in the project root.

import { randomUUID } from "node:crypto";
import type { RequestContext } from "../types.js";
import { parseBigIntJSON } from "../utils/json-bigint.js";
import { request } from "./http.js";

/** A model reads whole documents here; the platform sends heartbeats meanwhile. */
const TIMEOUT_MS = 600_000;

type DraftRequest = {
  message: string;
  /** Repeating one returns the run it started; made up when left out. */
  client_request_id?: string;
  thread_id?: string;
  model_id?: string;
  [field: string]: unknown;
};

export type BusinessKnowledgeDraftRequest = Omit<DraftRequest, "message"> & {
  message?: string;
  task:
    | "suggest_rule"
    | "suggest_term"
    | "extract_rules"
    | "extract_terms"
    | "define_terms"
    | "convert_rule";
};
export type MetricDraftRequest = DraftRequest & {
  scope: {
    owner_object_type_id: string;
    metric_type: "atomic" | "derived" | "composite";
    mode: "create" | "edit";
    metric_id?: string;
    draft_version?: number;
  };
  base_form_revision: string;
  form_snapshot: Record<string, unknown>;
  candidates: Record<string, unknown>;
};
export type HandlingInputsDraftRequest = Omit<DraftRequest, "message"> & {
  message?: string;
  scope: { action_type_id: string };
  event: Record<string, unknown>;
  event_class: Record<string, unknown>;
  subject: Record<string, unknown>;
  inputs: unknown[];
};

export interface DraftResult {
  run_id?: string;
  thread_id?: string;
  /** What the assistant proposes. Nothing is saved: check it, then create it. */
  proposal: unknown;
}

/** The run ended without a proposal; `code`, `stage` and `field` are what the platform said. */
export class DraftRunError extends Error {
  readonly runId?: string;
  readonly code?: string;
  readonly stage?: string;
  readonly field?: string;
  constructor(status: string, runId: string | undefined, error: Record<string, unknown> = {}) {
    const text = (key: string) => (typeof error[key] === "string" ? String(error[key]) : undefined);
    const why = [text("code"), text("detail") ?? text("reason"), text("field")].filter(Boolean);
    super(
      `The draft run ${runId ? `${runId} ` : ""}ended as ${status}${why.length ? `: ${why.join(" — ")}` : ""}`,
    );
    this.name = "DraftRunError";
    this.runId = runId;
    this.code = text("code");
    this.stage = text("stage");
    this.field = text("field");
  }
}

function events(body: string): Array<{ name: string; data: Record<string, unknown> }> {
  return body.split(/\r?\n\r?\n/).flatMap((block) => {
    const lines = block.split(/\r?\n/);
    const field = (prefix: string) =>
      lines.filter((line) => line.startsWith(prefix)).map((line) => line.slice(prefix.length));
    const data = field("data:").join("\n").trim();
    // A block without data is a heartbeat comment.
    if (!data) return [];
    const parsed = parseBigIntJSON(data) as Record<string, unknown>;
    return [{ name: field("event:").join("").trim(), data: parsed }];
  });
}

async function draft(
  ctx: RequestContext,
  assistant: "business-knowledge" | "metric-design" | "handling-inputs",
  knId: string,
  body: Record<string, unknown> & { scope?: object; client_request_id?: string },
): Promise<DraftResult> {
  const stream = await request<ReturnType<typeof events>>(
    ctx,
    `/api/bkn-agent/v1/${assistant}/executions`,
    {
      method: "POST",
      headers: { accept: "text/event-stream" },
      body: {
        ...body,
        client_request_id: body.client_request_id ?? randomUUID(),
        scope: { ...body.scope, kn_id: knId },
      },
      responseParser: events,
      timeoutMs: TIMEOUT_MS,
      headersTimeoutMs: TIMEOUT_MS,
    },
  );
  const last = (name: string) => stream?.filter((event) => event.name === name).at(-1)?.data;
  const meta = last("meta") as { run_id?: string; thread_id?: string } | undefined;
  const terminal = last("terminal") as { status?: string; error?: Record<string, unknown> };
  const proposal = last("proposal");
  if (terminal?.status !== "succeeded" || !proposal) {
    throw new DraftRunError(
      terminal?.status ?? "interrupted",
      meta?.run_id,
      terminal?.error ?? undefined,
    );
  }
  return {
    run_id: meta?.run_id,
    thread_id: meta?.thread_id,
    proposal: "content" in proposal ? proposal.content : proposal,
  };
}

/** Assistants that draft definitions for a person to check; they run for user accounts only. */
export function knDrafting(ctx: RequestContext, knId: string) {
  return {
    /** Rules, terms and definitions from text, or what a rule could be configured as. */
    businessKnowledge: (body: BusinessKnowledgeDraftRequest) =>
      draft(ctx, "business-knowledge", knId, { ...body, message: body.message ?? body.task }),
    /** The form of an object metric. */
    metric: (body: MetricDraftRequest) => draft(ctx, "metric-design", knId, body),
    /** Values for the inputs of an action that handles an event. */
    handlingInputs: (body: HandlingInputsDraftRequest) => draft(ctx, "handling-inputs", knId, body),
  };
}
