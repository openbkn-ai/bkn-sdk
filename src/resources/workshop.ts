// Copyright (c) 2026 OpenBKN. All rights reserved.
// Licensed under the Apache License, Version 2.0. See the LICENSE file in the project root.

import {
  AGENT_ENTRY_PATH,
  type AgentEntry,
  type AnalysisInput,
  type AnalysisList,
  type AnalysisListOptions,
  type AnalysisResult,
  type GraphAnalysis,
  type UpdateAnalysisInput,
  analysisPath,
  analysisResultPath,
  networkAnalysesPath,
  workshopRequest,
} from "../api/workshop.js";
import type { RequestContext } from "../types.js";

/** Enterprise: the caller's Workshop apps for their own Agent, and analysis canvases. */
export function workshop(ctx: RequestContext) {
  const headers = (key?: string) => (key === undefined ? undefined : { "Idempotency-Key": key });
  return {
    /**
     * The apps the caller may use, with a skill and an MCP address for the
     * chosen ones: `apps`, or the suggested ones without it. `language` is the
     * skill's; the platform's own without it.
     */
    agentEntry: (options: { apps?: string[]; language?: string } = {}) =>
      workshopRequest<AgentEntry>(ctx, AGENT_ENTRY_PATH, {
        query: { apps: options.apps?.join(",") },
        headers:
          options.language === undefined ? undefined : { "Accept-Language": options.language },
      }),
    listAnalyses: (query: AnalysisListOptions & { scope?: "all" | "mine" | "shared" } = {}) =>
      workshopRequest<AnalysisList>(ctx, "/analyses", { query: { ...query } }),
    listNetworkAnalyses: (networkId: string, query: AnalysisListOptions = {}) =>
      workshopRequest<AnalysisList>(ctx, networkAnalysesPath(networkId), { query: { ...query } }),
    createAnalysis: (networkId: string, body: AnalysisInput, idempotencyKey?: string) =>
      workshopRequest<GraphAnalysis>(ctx, networkAnalysesPath(networkId), {
        body,
        headers: headers(idempotencyKey),
      }),
    getAnalysis: (id: string, definition?: boolean) =>
      workshopRequest<GraphAnalysis>(ctx, analysisPath(id), { query: { definition } }),
    updateAnalysis: (id: string, body: UpdateAnalysisInput) =>
      workshopRequest<GraphAnalysis>(ctx, analysisPath(id), { method: "PUT", body }),
    deleteAnalysis: (id: string) =>
      workshopRequest<void>(ctx, analysisPath(id), { method: "DELETE" }),
    /** Record which external system manages sharing. Permissions are managed by bkn-safe. */
    setAnalysisSharing: (id: string, managedBy: string) =>
      workshopRequest<GraphAnalysis>(ctx, `${analysisPath(id)}/sharing`, {
        method: "PUT",
        body: { managed_by: managedBy },
      }),
    copyAnalysis: (id: string, name?: string, idempotencyKey?: string) =>
      workshopRequest<GraphAnalysis>(ctx, `${analysisPath(id)}:copy`, {
        body: name === undefined ? {} : { name },
        headers: headers(idempotencyKey),
      }),
    listAnalysisResults: (id: string) =>
      workshopRequest<{ entries: AnalysisResult[] }>(ctx, `${analysisPath(id)}/results`),
    putAnalysisResult: (id: string, cardId: string, record: Record<string, unknown>) =>
      workshopRequest<AnalysisResult>(ctx, analysisResultPath(id, cardId), {
        method: "PUT",
        body: { record },
      }),
    deleteAnalysisResult: (id: string, cardId: string) =>
      workshopRequest<void>(ctx, analysisResultPath(id, cardId), { method: "DELETE" }),
  };
}
