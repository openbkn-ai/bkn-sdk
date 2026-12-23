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

function segment(id: string): string {
  if (!id.trim() || id === "." || id === "..")
    throw new InputError("A valid identifier is required.");
  return encodeURIComponent(id);
}

export function workshopRequest<T>(ctx: RequestContext, path: string, init: RequestInitEx = {}) {
  return request<T>(ctx, BASE + path, { ...init, responseParser: parseBigIntJSON });
}

export const analysisPath = (id: string) => `/analyses/${segment(id)}`;
export const networkAnalysesPath = (id: string) => `/kns/${segment(id)}/analyses`;
export const analysisResultPath = (id: string, cardId: string) =>
  `${analysisPath(id)}/results/${segment(cardId)}`;
