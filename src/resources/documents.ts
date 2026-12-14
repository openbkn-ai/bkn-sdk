// Copyright (c) 2026 OpenBKN. All rights reserved.
// Licensed under the Apache License, Version 2.0. See the LICENSE file in the project root.

import { request } from "../api/http.js";
import type { RequestContext } from "../types.js";
import { InputError } from "../utils/errors.js";
import { parseBigIntJSON } from "../utils/json-bigint.js";
import { projectConstruction } from "./project-construction.js";

type Integer = number | bigint;

function segment(value: string | Integer): string {
  const id = String(value);
  if (!id.trim() || id === "." || id === "..")
    throw new InputError("A valid identifier is required.");
  return encodeURIComponent(id);
}

export interface ConceptCoverage {
  action: "new" | "reuse" | "extend" | "pending" | "exclude";
  name: string;
  reason: string;
  object_type_id?: string;
  existing_object_type_id?: string;
  review_reason?: string;
  field_changes?: Array<{ name: string; existing_type?: string; proposed_type: string }>;
  blocked_relations?: string[];
  citations: Array<{
    knowledge_base_id: string;
    file_id: string;
    content_version_id: string;
    block_id: string;
    start: number;
    end: number;
  }>;
}

export interface ProjectModelExtraction {
  id: string;
  state: "running" | "ready" | "succeeded" | "failed" | "stopped";
  phase: "reading" | "analyzing" | "writing" | "";
  files: number;
  added_objects: number;
  added_relations: number;
  added_concepts: number;
  reason?: string;
  coverage?: ConceptCoverage[];
  [field: string]: unknown;
}

type ExtractionRequest = {
  selection_id: string;
  selection_revision: Integer;
  draft_update_time: Integer;
};

export function project(ctx: RequestContext) {
  return {
    ...projectConstruction(ctx),
    /** @deprecated Legacy project API. Use forProject(projectId).buildFileModel() on construction deployments. */
    modelExtractions: (projectId: string) => {
      const base = `/api/bkn-project/v1/projects/${segment(projectId)}/kb/model-extractions`;
      const action = (id: string, name: "apply" | "stop") =>
        request<{ extraction: ProjectModelExtraction; draft?: unknown; trial?: unknown }>(
          ctx,
          `${base}/${segment(id)}:${name}`,
          { method: "POST", responseParser: parseBigIntJSON },
        );
      return {
        current: () =>
          request<{ extraction: ProjectModelExtraction | null }>(ctx, `${base}/current`, {
            responseParser: parseBigIntJSON,
          }),
        start: (body: ExtractionRequest) =>
          request<{ extraction: ProjectModelExtraction }>(ctx, base, {
            method: "POST",
            body,
            responseParser: parseBigIntJSON,
          }),
        apply: (id: string) => action(id, "apply"),
        stop: (id: string) => action(id, "stop"),
      };
    },
  };
}

export interface KnowledgeBaseResponse<T> {
  code: number;
  msg: string;
  data: T | null;
  status_code: number;
  success: boolean;
}

type Dataset = { id: Integer; name: string; operations: string[]; [field: string]: unknown };
type Document = { id: Integer; dataset_id: Integer; name: string; [field: string]: unknown };
type Connection = { id: Integer; name: string; connector: string; [field: string]: unknown };
type Source = {
  id: Integer;
  kb_id: Integer;
  connection_id: Integer;
  state: string;
  [field: string]: unknown;
};
type DocumentFilters = {
  page?: number;
  page_size?: number;
  keywords?: string;
  catalog_code?: string;
  vendor?: string;
  material_type?: string;
  source_id?: string | number;
  source_path?: string;
};

export function knowledgeBase(ctx: RequestContext) {
  const root = "/api/kb/v1/knowledge_base";
  const list = <T>(path: string, query?: Record<string, string | number | undefined>) =>
    request<KnowledgeBaseResponse<T>>(ctx, root + path, { query, responseParser: parseBigIntJSON });
  return {
    datasets: (query?: { name?: string }) => list<Dataset[]>("/datasets", query),
    documents: (datasetId: Integer, query?: DocumentFilters) =>
      list<{ items: Document[]; total: number }>(
        `/datasets/${segment(datasetId)}/documents`,
        query,
      ),
    connections: () => list<Connection[]>("/connections"),
    sources: (datasetId: Integer) => list<Source[]>(`/datasets/${segment(datasetId)}/sources`),
  };
}
