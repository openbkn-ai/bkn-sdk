// Copyright (c) 2026 OpenBKN. All rights reserved.
// Licensed under the Apache License, Version 2.0. See the LICENSE file in the project root.

import type { RequestContext } from "../types.js";
import type { BusinessAccount } from "./business-rules.js";
import { forNetwork, segment } from "./kn-lifecycle.js";

/** Agents receive active terms only. */
export type BusinessTermStatus = "candidate" | "active" | "disabled";
export type BusinessTermSpelling = {
  text: string;
  /** Defaults to alias. */
  kind?: "english" | "abbreviation" | "alias";
};

/** An update replaces every field: one left out is cleared. */
export type BusinessTermInput = {
  term: string;
  definition?: string;
  category?: string;
  source?: string;
  spellings?: BusinessTermSpelling[];
};

export type BusinessTerm = Required<BusinessTermInput> & {
  id: string;
  kn_id: string;
  status: BusinessTermStatus;
  origin: "manual" | "import" | "ai" | "project";
  /** The import that added the term, or empty. */
  import_id: string;
  create_by: BusinessAccount;
  create_time: number;
  update_by: BusinessAccount;
  update_time: number;
};

export type BusinessTermQuery = {
  keyword?: string;
  category?: string;
  status?: BusinessTermStatus;
  offset?: number;
  limit?: number;
};

export type BusinessTermStatusResult = {
  updated: number;
  skipped: Array<{ id: string; reason: "not_found" | "status_not_applicable" }>;
};

export type BusinessTermImport = {
  /** The caller's name for the import, the same in each of its batches. */
  import_id: string;
  /** Status of the terms added; defaults to active. */
  mode?: "active" | "candidate";
  origin?: "import" | "ai" | "project";
  /** For a term that exists: skip it (default), or merge in its new spellings. */
  on_conflict?: "skip" | "merge";
  /** One batch, at most 5000 terms unless the deployment changed the limit. */
  terms: BusinessTermInput[];
};
type ImportCounts = { added: number; merged: number; skipped: number; failed: number };
export type BusinessTermImportResult = ImportCounts & {
  import_id: string;
  /** The rows skipped or failed; `index` is the position in `terms`. */
  rows: Array<{ index: number; term: string; status: "skipped" | "failed"; reason: string }>;
  /** All batches of the import together. */
  import_total: ImportCounts;
};

export type BusinessTermChange = {
  id: string;
  /** Empty for an import. */
  term_id: string;
  op: "create" | "update" | "confirm" | "disable" | "enable" | "delete" | "import";
  detail: Record<string, unknown>;
  update_by: BusinessAccount;
  update_time: number;
};

export function knBusinessTerms(ctx: RequestContext, knId: string) {
  const call = forNetwork(ctx, knId);
  const base = "/business-terms";
  const termPath = (termId: string) => `${base}/${segment(termId)}`;
  return {
    list: (query?: BusinessTermQuery) =>
      call<{ entries: BusinessTerm[]; total_count: number; categories: string[] }>(base, { query }),
    create: (body: BusinessTermInput) => call<BusinessTerm>(base, { method: "POST", body }),
    update: (termId: string, body: BusinessTermInput) =>
      call<BusinessTerm>(termPath(termId), { method: "PUT", body }),
    delete: (termId: string) => call<void>(termPath(termId), { method: "DELETE" }),
    /** A term in another status than the action starts from is skipped and reported. */
    setStatus: (termIds: string[], action: "confirm" | "disable" | "enable") =>
      call<BusinessTermStatusResult>(`${base}/status`, {
        method: "POST",
        body: { term_ids: termIds, action },
      }),
    import: (body: BusinessTermImport) =>
      call<BusinessTermImportResult>(`${base}/import`, { method: "POST", body }),
    changes: (query?: { term_id?: string; offset?: number; limit?: number }) =>
      call<{ entries: BusinessTermChange[]; total_count: number }>(`${base}/changes`, { query }),
    /** The terms, of any status, whose name or spelling is the same word as each text. */
    lookup: (texts: string[]) =>
      call<{
        entries: Array<{
          text: string;
          terms: Array<Pick<BusinessTerm, "id" | "term" | "status">>;
        }>;
      }>(`${base}/lookup`, { method: "POST", body: { texts } }),
  };
}
