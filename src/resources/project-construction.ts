// Copyright (c) 2026 OpenBKN. All rights reserved.
// Licensed under the Apache License, Version 2.0. See the LICENSE file in the project root.

import type { RequestInitEx } from "../api/http.js";
import { constructionRequest, projectSegment } from "../api/project-construction.js";
import type { RequestContext } from "../types.js";

type Integer = number | bigint;
type ProjectData = Record<string, unknown>;
type Page<T> = { entries: T[] | null; has_more: boolean };

export interface ConstructionProject extends ProjectData {
  id: string;
  name: string;
  network_id: string;
  network_name?: string;
  mode: "new" | "existing";
  status: string;
  round: number;
  round_closed: boolean;
  draft_revision: Integer;
  baseline_version?: number;
  published_version?: number;
  goal: string;
  resource_id: string;
  can_retry: boolean;
  updated_at: Integer;
  config: ConstructionConfiguration;
}

export type CreateConstructionProject =
  | { name: string; mode?: "new"; network_name?: string }
  | { name: string; mode: "existing"; network_id: string; baseline_version: number };

export interface ConstructionProjectListQuery {
  keyword?: string;
  status?: "idle" | "ready" | "building" | "attention";
  limit?: number;
  offset?: number;
}

export interface ConstructionFileRef {
  base_id: Integer;
  file_id: Integer;
  content_version_id: string;
}

type FilePurpose = "guidance" | "fact" | "acceptance" | "api_document";

export interface ConstructionConfiguration {
  resource_name?: string;
  instructions?: string;
  sample_ratio?: number;
  requirements?: { name: string; text: string }[];
  files?: (Omit<ConstructionFileRef, "content_version_id"> & {
    name: string;
    content_version_id?: string;
    catalog_id?: string;
    base_name?: string;
    mime_type?: string;
    parse_status?: string;
    purposes?: FilePurpose[];
    purposes_manual?: boolean;
    guidance_table_ids?: string[];
    purpose_scan?: {
      content_version_id: string;
      purposes: FilePurpose[];
      reason?: string;
      openapi?: boolean;
    };
  })[];
  tables?: {
    id: string;
    name: string;
    catalog?: string;
    identity_fields?: string[];
    skip_round?: number;
    skip_reason?: string;
  }[];
  build_table_ids?: string[];
}

export interface ConstructionBuildInput {
  config?: ConstructionConfiguration;
  goal?: string;
  resource_id?: string;
  round?: number;
  next_round?: boolean;
  reextract?: boolean;
}

export interface ConstructionPackage {
  format: "openbkn-construction-project";
  format_version: 1;
  name: string;
  goal: string;
  resource_id: string;
  config: ConstructionConfiguration;
}

type DraftRef = { round: number; draft_revision: Integer };
type RevisionRef = { round: number; revision: Integer };
type DefinitionRef = { kind: string; id: string };
type DefinitionChange = DefinitionRef & { old_name: string; new_name: string };
type MetricInput = DraftRef & { object_id: string; operation?: string; property?: string };
type CapabilityInput = DraftRef & {
  kind: string;
  id: string;
  tool?: string;
  action?: { object_id: string; name: string; intent: string; tool_revision: string };
};

export interface ConstructionWorkflowInput extends DraftRef {
  table_ids?: string[];
  file_refs?: ConstructionFileRef[];
  file_extraction?: string;
  tables_only?: boolean;
  fill_gaps?: boolean;
  relations_only?: boolean;
  changes_only?: boolean;
  resume_kinetics?: boolean;
  kinetics?: {
    lookup?: DraftRef & { object: string; property: string; sample: string };
    metric?: MetricInput;
    capability?: CapabilityInput;
  }[];
}

export interface ConstructionWorkflow extends ProjectData {
  id: string;
  stage: string;
  status: string;
  round: number;
  draft_revision: Integer;
}

export interface ConstructionModel extends ProjectData {
  objects: ProjectData[];
  relations: ProjectData[];
  capabilities: ProjectData[] | null;
  revision?: Integer;
  version?: number;
}

export interface ConstructionDelivery extends ProjectData {
  result: string;
  can_publish: boolean;
  can_retry_publish: boolean;
  publication_review?: { id: string; draft_revision: Integer; warnings: ProjectData[] };
}

export type ConstructionDimension =
  | "definition"
  | "data"
  | "capabilities"
  | "scenarios"
  | "relations"
  | "regression";
export type ConstructionDimensionInput = DraftRef & {
  keys?: ConstructionDimension[];
  suite_id?: string;
};

export interface ConstructionValidationInput {
  round?: number;
  draft_revision: Integer;
  suite_id?: string;
  suite_version?: number;
  include_object_checks?: boolean;
  function_check?: {
    binding_id: string;
    binding_name: string;
    arguments_json: string;
    expected_json: string;
    evidence_ref: string;
  };
  skill_check?: {
    binding_id: string;
    binding_name: string;
    entry_point: string;
    arguments: string[];
    expected_stdout: string | null;
    evidence_ref: string;
  };
}

export interface ConstructionPublishInput {
  round?: number;
  draft_revision: Integer;
  label?: string;
  notes: string;
  run_id?: string;
  review_id?: string;
  confirm_warnings?: boolean;
}

export interface ConstructionRelease {
  version: number;
  label: string;
}

type ChatMessage = { role: "user" | "assistant"; text: string };
type AssistantTurn = ChatMessage & { result?: string; source_report?: ProjectData };
type ConversationSummary = { id: string; title: string; revision: Integer; updated_at: Integer };

export interface ConstructionAssistantInput {
  messages: ChatMessage[];
  section: "network" | "sources" | "validation" | "releases";
  model_id?: string;
  source_context?: { round: number; source_ids: string[] };
}

export interface ConstructionScenarios {
  revision: Integer;
  scenarios: { name: string; purpose: string }[];
  links: Record<string, string>;
}

// Leave room for the server to return a structured timeout or pending publication receipt.
const validationTimeout = 130_000;
const generateTimeout = 190_000;
const publishTimeout = 100_000;
const fileTimeout = 250_000;

export function projectConstruction(ctx: RequestContext) {
  const call = <T>(path: string, options?: RequestInitEx) =>
    constructionRequest<T>(ctx, path, options);
  return {
    list: (query: ConstructionProjectListQuery = {}) =>
      call<{ entries: ConstructionProject[] | null; total: number }>("/projects", {
        query: { ...query },
      }),
    create: (body: CreateConstructionProject) => call<ConstructionProject>("/projects", { body }),
    getTarget: (networkId: string) =>
      call<{ id: string; name: string; baseline_version: number; project_id?: string }>(
        `/targets/${projectSegment(networkId)}`,
      ),
    previewPackage: (body: ConstructionPackage) =>
      call<{ name: string; requirements: number; tables: number; files: number }>(
        "/project-packages/preview",
        { body },
      ),
    importPackage: (body: {
      target: CreateConstructionProject;
      package: ConstructionPackage;
      keep_sources: boolean;
    }) => call<ConstructionProject>("/project-packages/import", { body }),
    forProject: (id: string) => {
      const base = `/projects/${projectSegment(id)}`;
      const read = <T = ProjectData>(path: string, query?: RequestInitEx["query"]) =>
        call<T>(base + path, { query });
      const write = <T = ProjectData>(
        path: string,
        body: unknown,
        options: Pick<RequestInitEx, "method" | "timeoutMs" | "query"> = {},
      ) => call<T>(base + path, { method: "POST", ...options, body });

      return {
        get: () => read<ConstructionProject>(""),
        rename: (name: string) => write<ConstructionProject>("", { name }, { method: "PATCH" }),
        delete: (confirmedName: string) =>
          write<void>("", { name: confirmedName }, { method: "DELETE" }),
        exportPackage: () => read<ConstructionPackage>("/export"),
        configure: (body: ConstructionBuildInput & { config: ConstructionConfiguration }) =>
          write<ConstructionProject>("/configuration", body, { method: "PUT" }),
        build: (body: ConstructionBuildInput) => write<ConstructionProject>("/build", body),
        getSourceChanges: () => read("/source-changes"),
        repairSource: (
          body: DraftRef & {
            object_id: string;
            table_id: string;
            property_id: string;
            previous_column: string;
            column: string;
            previous_type?: string;
            target_type?: string;
          },
        ) => write<ConstructionProject>("/source-repair", body),
        getWorkflow: () => read<{ workflow: ConstructionWorkflow | null }>("/workflow"),
        listWorkflows: (offset?: number) =>
          read<Page<ConstructionWorkflow>>("/workflows", { offset }),
        startWorkflow: (body: ConstructionWorkflowInput) =>
          write<ConstructionWorkflow>("/workflow", body),
        createCountMetric: (body: Omit<MetricInput, "operation">) =>
          write<ConstructionProject>("/metrics/count", body),
        createMetric: (body: MetricInput) => write<ConstructionProject>("/metrics", body),
        fuseSources: (
          body: DraftRef & {
            object_id: string;
            table_id: string;
            column?: string;
            columns?: string[];
          },
        ) => write<ConstructionProject>("/fusion", body),
        bindCapability: (body: CapabilityInput) => write<ConstructionProject>("/capability", body),
        generateSkillDraft: (document: number) =>
          write<{ content: string }>(
            "/capability/skill-draft",
            { document },
            { timeoutMs: fileTimeout },
          ),
        buildRelation: (body: {
          round: number;
          source: string;
          target: string;
          target_field?: string;
        }) => write<ConstructionProject>("/relations", body),
        listRounds: (offset?: number) => read<Page<ProjectData>>("/rounds", { offset }),
        abandonRound: (round: number) => write<Record<string, never>>("/rounds/abandon", { round }),
        getDelivery: () => read<ConstructionDelivery>("/delivery"),
        getScenarios: () => read<ConstructionScenarios>("/validation-scenarios"),
        saveScenarios: (body: ConstructionScenarios) =>
          write<ConstructionScenarios>("/validation-scenarios", body, { method: "PUT" }),
        runScenario: (body: RevisionRef & { scenario?: string }) =>
          write("/validation-scenarios/run", body, { timeoutMs: validationTimeout }),
        startValidation: (body: ConstructionValidationInput) =>
          write("/delivery/validation", body, { timeoutMs: validationTimeout }),
        generateValidationSets: (body: ConstructionDimensionInput) =>
          write<Record<string, never>>("/delivery/dimensions/generate", body, {
            timeoutMs: generateTimeout,
          }),
        runValidationSets: (body: ConstructionDimensionInput) =>
          write<Record<string, never>>("/delivery/dimensions/run", body, {
            timeoutMs: validationTimeout,
          }),
        validateRequirements: (body: DraftRef) =>
          write("/delivery/requirements", body, { timeoutMs: validationTimeout }),
        validateActions: (body: DraftRef) =>
          write("/delivery/actions", body, { timeoutMs: 55_000 }),
        publish: (body: ConstructionPublishInput) =>
          write<ConstructionRelease>("/delivery/publish", body, { timeoutMs: publishTimeout }),
        retryPublication: (round?: number) =>
          write<ConstructionRelease>("/delivery/publish/retry", undefined, {
            query: { round },
            timeoutMs: publishTimeout,
          }),
        askAssistant: (body: ConstructionAssistantInput) =>
          write<ProjectData & { reply: string; action: string }>("/assistant", body, {
            timeoutMs: fileTimeout,
          }),
        listConversations: (offset?: number) =>
          read<Page<ConversationSummary>>("/assistant/conversations", { offset }),
        getConversation: (conversationId: string) =>
          read<ConversationSummary & { turns: AssistantTurn[] }>(
            `/assistant/conversations/${projectSegment(conversationId)}`,
          ),
        saveConversation: (
          conversationId: string,
          body: { revision: Integer; turns: AssistantTurn[] },
        ) =>
          write<ConversationSummary & { turns: AssistantTurn[] }>(
            `/assistant/conversations/${projectSegment(conversationId)}`,
            body,
            { method: "PUT" },
          ),
        deleteConversation: (conversationId: string) =>
          write<void>(`/assistant/conversations/${projectSegment(conversationId)}`, undefined, {
            method: "DELETE",
          }),
        suggestFilePurposes: (body: ConstructionFileRef) =>
          write("/file-purpose", body, { timeoutMs: 70_000 }),
        listFileConcepts: () => read<ProjectData[] | null>("/file-concepts"),
        getFileVersionChanges: () => read("/file-version-changes"),
        getFileConcepts: (file: ConstructionFileRef) =>
          read(
            `/file-concepts/${projectSegment(file.base_id)}/${projectSegment(file.file_id)}/${projectSegment(file.content_version_id)}`,
          ),
        extractFileConcepts: (body: ConstructionFileRef) =>
          write("/file-concepts", body, { timeoutMs: fileTimeout }),
        buildFileModel: (body: ConstructionFileRef & RevisionRef) =>
          write<ConstructionProject>("/file-model", body, { timeoutMs: fileTimeout }),
        buildFileInstances: (
          body: ConstructionFileRef &
            RevisionRef & { quantity?: { object_id: string; property_id: string } },
        ) => write<ConstructionProject>("/file-instances", body),
        getDraft: () => read<ConstructionModel>("/draft"),
        reviewDefinitionNames: (
          body: RevisionRef & { kind: string; model_id?: string; guidance?: string },
        ) => write("/definition-names/review", body, { timeoutMs: fileTimeout }),
        suggestDefinitionNames: (
          body: RevisionRef & { targets: DefinitionRef[]; model_id?: string },
        ) =>
          write<{ changes: DefinitionChange[] | null }>("/definition-names/suggest", body, {
            timeoutMs: fileTimeout,
          }),
        applyDefinitionNames: (body: RevisionRef & { changes: DefinitionChange[] }) =>
          write<ConstructionProject>("/definition-names/apply", body),
        getRunningModel: () => read<ConstructionModel>("/running-model"),
        getPublishedModel: (version: number) =>
          read<ConstructionModel>(`/versions/${projectSegment(version)}/model`),
        getSample: (resourceId?: string) =>
          read<{
            columns: string[];
            rows: ProjectData[] | null;
            name: string;
            column_display_names?: Record<string, string>;
          }>("/sample", { resource_id: resourceId }),
        checkSourceIdentity: (body: { resource_id: string; fields?: string[] }) =>
          write("/source-identity", body),
        listKnowledgeBases: (query?: RequestInitEx["query"]) => read("/kb/knowledge-bases", query),
        listKnowledgeCatalogs: (query?: RequestInitEx["query"]) => read("/kb/catalogs", query),
        listKnowledgeFiles: (query?: RequestInitEx["query"]) => read("/kb/files", query),
        getKnowledgeSourceSummary: (query?: RequestInitEx["query"]) => read("/kb/summary", query),
      };
    },
  };
}
