// Copyright (c) 2026 OpenBKN. All rights reserved.
// Licensed under the Apache License, Version 2.0. See the LICENSE file in the project root.

import type { RequestContext } from "../types.js";
import { InputError } from "../utils/errors.js";
import { parseBigIntJSON } from "../utils/json-bigint.js";
import { type RequestInitEx, request } from "./http.js";

const BASE = "/api/workshop/v1";

export type AnalysisKind = "analysis" | "whatif" | "graph";

export interface AnalysisListOptions {
  kind?: AnalysisKind[];
  cursor?: string;
  limit?: number;
}

export interface GraphAnalysis extends Record<string, unknown> {
  id: string;
  kn_id: string;
  name: string;
  kind: AnalysisKind;
  definition?: Record<string, unknown>;
  revision: number;
  operations: string[];
  hidden?: { key: string; reason: "not_visible" | "unavailable" }[];
}

export interface AnalysisInput {
  name: string;
  kind?: AnalysisKind;
  definition: Record<string, unknown>;
  managed_by?: string;
  source?: { app_id: string; task_id?: string; events: string[] };
}

export interface UpdateAnalysisInput {
  name?: string;
  definition: Record<string, unknown>;
  revision: number;
  keep_hidden?: string[];
  keep_aggregates?: { seed: string; relation_type_id: string; walk: string }[];
}

export interface AnalysisList {
  entries: GraphAnalysis[];
  next_cursor: string;
}

export interface AnalysisResult extends Record<string, unknown> {
  card_id: string;
  record?: Record<string, unknown>;
  size: number;
  runner: string;
  run_time: number | bigint;
}

/** One situation an app handles: a kind of event it gathers into tasks. */
export interface AppCard extends Record<string, unknown> {
  event_type: string;
  name: string;
  /** What it is for; empty when the event type has no description. */
  when: string;
}

export interface EntryApp extends Record<string, unknown> {
  id: string;
  name: string;
  description: string;
  kn: { id: string; name: string };
  workspace_id: string;
  /** 0 when the app was never published. */
  current_version: number;
  cards: AppCard[];
  open_tasks: number;
  /** Chosen when the caller names no apps. */
  suggested: boolean;
  chosen: boolean;
}

/** What a person's own Agent is set up from. */
export interface AgentEntry extends Record<string, unknown> {
  apps: EntryApp[];
  /** Null when no app is chosen; the digest is empty when the platform could not tell this time. */
  skill: { name: string; text: string; digest: string } | null;
  /** The MCP address for the chosen apps, from the platform's root. */
  mcp_path: string;
}

function segment(id: string): string {
  if (!id.trim() || id === "." || id === "..")
    throw new InputError("A valid identifier is required.");
  return encodeURIComponent(id);
}

export function workshopRequest<T>(ctx: RequestContext, path: string, init: RequestInitEx = {}) {
  return request<T>(ctx, BASE + path, { ...init, responseParser: parseBigIntJSON });
}

export const AGENT_ENTRY_PATH = "/me/agent-entry";
export const analysisPath = (id: string) => `/analyses/${segment(id)}`;
export const networkAnalysesPath = (id: string) => `/kns/${segment(id)}/analyses`;
export const analysisResultPath = (id: string, cardId: string) =>
  `${analysisPath(id)}/results/${segment(cardId)}`;
