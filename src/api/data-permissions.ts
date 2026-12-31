// Copyright (c) 2026 OpenBKN. All rights reserved.
// Licensed under the Apache License, Version 2.0. See the LICENSE file in the project root.

import type { RequestContext } from "../types.js";
import { request } from "./http.js";

const ROOT = "/api/safe/v1/admin/data-permission";

export type DataPermissionLevel = "none" | "schema" | "masked" | "full";

export interface DataPermissionNamespace {
  source: "local" | "sso";
  provider_id?: string;
  system_key?: string;
  organization?: string;
  organization_roots?: Record<string, string>;
  max_age_seconds?: number;
}

export type DataPermissionRelationPath = {
  strategy?: "auto" | "same_source";
  start_object_type_id: string;
  start_property: string;
  start_type: "string" | "integer";
  edges: Array<{ relation_type_id: string; direction: "forward" | "reverse" }>;
  version?: string;
};

export type ValidateDataPermissionRelationInput = {
  object_type_ref: string;
  property: string;
  type: "string" | "integer";
  path: DataPermissionRelationPath;
};

export interface DataPermissionObjectMapping {
  object_type_ref: string;
  model_version: string;
  /** Derived from active bindings by the server. */
  readonly row_managed?: boolean;
  readonly column_managed?: boolean;
  namespace: DataPermissionNamespace;
  row_sources?: DataPermissionNamespace[];
  mixed_source?: boolean;
  namespace_filters?: Array<{
    property: string;
    type: "string" | "integer";
    value: string;
  }>;
  dimensions: Record<
    string,
    {
      execution_mode?: "direct" | "relation_path";
      relation_path?: DataPermissionRelationPath;
      property: string;
      identity:
        | "user_id"
        | "department_id"
        | "department_code"
        | "organization_id"
        | "external_department_id"
        | "external_user_id";
      type: "string" | "integer";
    }
  >;
}

export type DataPermissionBaseOperation = "view_detail" | "query_data" | "modify" | "delete";

export interface DataPermissionTemplate {
  id: string;
  name: string;
  local_only?: boolean;
  stopped?: boolean;
  base_operations?: DataPermissionBaseOperation[];
  base_effect?: "allow" | "deny";
  rows?: {
    namespace?: DataPermissionBinding["namespace"];
    all_data?: boolean;
    groups?: Array<
      Array<{
        dimension: string;
        scope:
          | "current_user"
          | "direct_departments"
          | "department_descendants"
          | "member_organizations";
      }>
    >;
  };
  columns?: {
    properties: Record<string, DataPermissionLevel>;
  };
}

export interface DataPermissionSelector {
  type: "user" | "role" | "department" | "organization" | "position";
  id: string;
  descendants?: boolean;
}

export interface DataPermissionBinding {
  id: string;
  template_id: string;
  object_type_refs: string[];
  subject: DataPermissionSelector;
  namespace?: Pick<
    DataPermissionNamespace,
    "source" | "provider_id" | "system_key" | "organization"
  >;
  limit?: DataPermissionSelector;
}

export interface DataPermissionConfiguration {
  objects: DataPermissionObjectMapping[];
  templates: DataPermissionTemplate[];
  bindings: DataPermissionBinding[];
}

export interface DataPermissionDraft {
  draft_revision: number;
  published_revision: number;
  configuration: DataPermissionConfiguration;
}

export interface PublishedDataPermissions {
  published_revision: number;
  configuration: DataPermissionConfiguration;
}

export interface DataPermissionModel {
  object_type_ref: string;
  published: boolean;
  model_version?: string;
  properties: Record<
    string,
    {
      display_name: string;
      type: "string" | "integer" | "boolean";
      exact_filterable: boolean;
    }
  >;
  all_properties?: Record<string, { display_name?: string; type: string; maskable: boolean }>;
}

export interface SaveDataPermissionDraftInput {
  expected_draft_revision: number;
  configuration: DataPermissionConfiguration;
}

export interface PublishDataPermissionInput {
  expected_draft_revision: number;
  expected_published_revision: number;
  releases?: Array<{
    object_type_ref: string;
    rows: boolean;
    columns: boolean;
  }>;
}

export interface PreviewDataPermissionInput {
  draft_revision: number;
  user_id: string;
  object_type_ref: string;
}

export interface DataPermissionPreview {
  sources?: {
    namespace: DataPermissionNamespace;
    department_ids?: string[];
    organization_ids?: string[];
    positions?: string[];
    diagnostics?: Array<{
      code: string;
      template_name?: string;
      binding_id?: string;
      subject_type?: string;
      subject_id?: string;
    }>;
    matches: Array<{
      template_id: string;
      template_name: string;
      binding_id: string;
      base_rule?: boolean;
      base_effect?: "allow" | "deny";
      namespace?: DataPermissionBinding["namespace"];
      row_rule: boolean;
      column_rule: boolean;
      department_ids?: string[];
      organization_ids?: string[];
    }>;
  };
  draft_revision: number;
  base_operations?: DataPermissionBaseOperation[];
  rows: Array<{
    ObjectTypeRef: string;
    Plan: { Predicate: unknown };
    EffectiveRowFilterDigest: string;
  }>;
  columns: Array<{
    object_type_ref: string;
    properties: Array<{
      name: string;
      level: DataPermissionLevel;
      source: string;
    }>;
  }>;
}

export function getDataPermissionDraft(ctx: RequestContext): Promise<DataPermissionDraft> {
  return request(ctx, `${ROOT}/draft`);
}

export function getPublishedDataPermissions(
  ctx: RequestContext,
): Promise<PublishedDataPermissions> {
  return request(ctx, `${ROOT}/published`);
}

export function getDataPermissionModel(
  ctx: RequestContext,
  objectTypeRef: string,
): Promise<DataPermissionModel> {
  return request(ctx, `${ROOT}/model`, {
    query: { object_type_ref: objectTypeRef },
  });
}

export function saveDataPermissionDraft(
  ctx: RequestContext,
  input: SaveDataPermissionDraftInput,
): Promise<DataPermissionDraft> {
  return request(ctx, `${ROOT}/draft`, { method: "PUT", body: input });
}

export function publishDataPermission(
  ctx: RequestContext,
  input: PublishDataPermissionInput,
): Promise<{ published_revision: number }> {
  return request(ctx, `${ROOT}/publish`, { method: "POST", body: input });
}

export function previewDataPermission(
  ctx: RequestContext,
  input: PreviewDataPermissionInput,
): Promise<DataPermissionPreview> {
  return request(ctx, `${ROOT}/preview`, { method: "POST", body: input });
}

export function validateDataPermissionRelation(
  ctx: RequestContext,
  input: ValidateDataPermissionRelationInput,
): Promise<{ version: string }> {
  return request(ctx, `${ROOT}/relation-model`, {
    method: "POST",
    body: input,
  });
}

export interface DataPermissionDirectory {
  providers: Array<{
    provider_id: string;
    provider_name: string;
    organization: string;
    last_success_at?: string | null;
    last_error_code?: string;
    systems: Array<{ system_key: string; system_name: string }>;
  }>;
  departments: Array<{
    id: string;
    parent_id?: string;
    name: string;
    path: string;
    external_dept_id: string;
    system_key: string;
  }>;
  total: number;
  positions?: string[];
}
export function validateDataPermissionDraft(
  ctx: RequestContext,
  input: SaveDataPermissionDraftInput,
): Promise<{ valid: boolean }> {
  return request(ctx, `${ROOT}/validate`, { method: "POST", body: input });
}
export function getDataPermissionDirectory(
  ctx: RequestContext,
  query: {
    provider_id?: string;
    system_key?: string;
    offset?: number;
    limit?: number;
    include_organization_roots?: boolean;
    include_positions?: boolean;
  } = {},
): Promise<DataPermissionDirectory> {
  return request(ctx, `${ROOT}/directory`, { query });
}
