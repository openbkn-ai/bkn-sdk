// Copyright (c) 2026 OpenBKN. All rights reserved.
// Licensed under the Apache License, Version 2.0. See the LICENSE file in the project root.

import type { RequestContext } from "../types.js";
import { InputError } from "../utils/errors.js";
import { parseBigIntJSON } from "../utils/json-bigint.js";
import { type RequestInitEx, request } from "./http.js";

type Revision = number | bigint;
type Page = { offset?: number; limit?: number };
type Notes = { notes?: string };
type Label = Notes & { label?: string };
type Publish = Label & {
  expected_running_version: Revision;
  expected_draft_revision: Revision;
  source?: { type?: string; project_id?: string; ref?: string };
  allow_outdated_base?: boolean;
  fail_on_skipped_sources?: boolean;
};
/** Answer `{status: "running"}` after five seconds instead of holding the connection. */
type Background = { background?: boolean };
type Reset = {
  expected_draft_revision: Revision;
  from_version?: number;
  overwrite_changes?: boolean;
};

export function segment(value: string | number): string {
  const text = String(value);
  if (!text.trim() || text === "." || text === "..") {
    throw new InputError("A non-empty knowledge network or item identifier is required.");
  }
  return encodeURIComponent(text);
}

export function forNetwork(ctx: RequestContext, id: string) {
  const base = `/api/bkn-backend/v1/knowledge-networks/${segment(id)}`;
  return <T = unknown>(path: string, options?: RequestInitEx) =>
    request<T>(ctx, base + path, {
      redirect: "manual",
      responseParser: parseBigIntJSON,
      ...options,
    });
}

export function knVersions(ctx: RequestContext, id: string) {
  const call = forNetwork(ctx, id);
  const change = (path: string, body: unknown, idempotencyKey?: string, inBackground = false) => {
    if (inBackground && idempotencyKey === undefined) {
      throw new InputError("A background operation needs an idempotency key to ask for later.");
    }
    return call(path, {
      method: "POST",
      body,
      headers: {
        ...(idempotencyKey === undefined ? {} : { "Idempotency-Key": idempotencyKey }),
        ...(inBackground ? { Prefer: "respond-async" } : {}),
      },
    });
  };
  const versionPath = (version: number) => `/versions/${segment(version)}`;

  return {
    state: () => call("/versioning"),
    enable: (body: Label = {}, key?: string, opts: Background = {}) =>
      change("/versioning", body, key, opts.background),
    /** `{status: "running"}` while the operation of this key runs, then what it answered. */
    operation: (key: string) => call(`/versioning/operations/${segment(key)}`),
    list: (query?: Page & { status?: string }) => call("/versions", { query }),
    get: (version: number) => call(versionPath(version)),
    history: (query?: Page) => call("/versions/events", { query }),
    referencedResources: () => call("/versions/referenced-resources"),
    publish: (body: Publish, key?: string, opts: Background = {}) =>
      change("/versions", body, key, opts.background),
    activate: (
      version: number,
      body: Notes & { expected_running_version: Revision },
      key?: string,
    ) => change(`${versionPath(version)}/activate`, body, key),
    deprecate: (version: number, body: Notes = {}, key?: string) =>
      change(`${versionPath(version)}/deprecate`, body, key),
    restore: (version: number, body: Notes = {}, key?: string) =>
      change(`${versionPath(version)}/restore`, body, key),
    purge: (version: number, body: Notes = {}, key?: string) =>
      change(`${versionPath(version)}/purge`, body, key),
    resetDraft: (body: Reset, key?: string) => change("/draft/reset", body, key),
    buildDraftIndex: () => change("/draft/index", undefined),
  };
}

type EventFilter = {
  event_type?: string;
  object_key?: string;
  from?: number | string;
  to?: number | string;
};
type EventList = EventFilter & { status?: string; cursor?: string; limit?: number };
type EventReport = {
  event_type: string;
  title: string;
  occurred_at?: Revision;
  object_key?: string;
  object_name?: string;
  object_attributes?: Record<string, unknown>;
  detail?: Record<string, unknown>;
  verify?: boolean;
};
type RuleCheck = {
  event_type: string;
  status: "ok" | "unknown";
  rule_version?: string;
  message?: string;
  hits?: Array<{
    key: string;
    name?: string;
    attributes?: Record<string, unknown>;
    detail?: Record<string, unknown>;
    identity?: Record<string, unknown>;
  }>;
  covered?: string[] | null;
};

export function knEvents(ctx: RequestContext, id: string) {
  const call = forNetwork(ctx, id);
  const eventPath = (eventId: string) => `/events/${segment(eventId)}`;
  return {
    list: (query?: EventList) => call("/events", { query }),
    get: (eventId: string) => call(eventPath(eventId)),
    report: (body: EventReport) => call("/events", { method: "POST", body }),
    verify: (eventId: string, reason?: string) =>
      call(`${eventPath(eventId)}/verify`, { method: "POST", body: { reason } }),
    change: (eventId: string, action: "reject" | "close" | "reopen", reason: string) =>
      call(`${eventPath(eventId)}/${action}`, { method: "POST", body: { reason } }),
    count: (query?: EventFilter) => call("/event-stats", { query }),
    ruleChecks: () => call("/rule-checks"),
    recordRuleCheck: (body: RuleCheck) => call("/rule-checks", { method: "POST", body }),
  };
}
