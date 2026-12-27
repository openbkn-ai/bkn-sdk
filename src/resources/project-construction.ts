// Copyright (c) 2026 OpenBKN. All rights reserved.
// Licensed under the Apache License, Version 2.0. See the LICENSE file in the project root.

import type { RequestInitEx } from "../api/http.js";
import {
  type ConstructionAssistantExecutionInput,
  constructionRequest,
  projectSegment,
  streamConstructionAssistant,
} from "../api/project-construction.js";
import type { RequestContext } from "../types.js";
import { InputError } from "../utils/errors.js";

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

export interface ConstructionFileText extends ConstructionFileRef {
  entries: { block_id: string; page_no: number; start: number; end: number; text: string }[];
  next_offset?: number;
  missing_blocks?: string[];
}

type FilePurpose = "guidance" | "fact" | "acceptance" | "api_document";

export interface ConstructionFileRecordTemplate {
  id: string;
  name: string;
  file_ids?: Integer[];
  definition: {
    objects: {
      name: string;
      key?: string;
      identity?: string[];
      fields: {
        id: string;
        label: string;
        type: ConstructionRecordPropertyType;
        required?: boolean;
      }[];
      rules: { pattern: string; file_pattern?: string; rows: Record<string, string>[] }[];
    }[];
    relations?: {
      source: string;
      target: string;
      pattern: string;
      source_value: string;
      target_value: string;
    }[];
  };
}

export interface ConstructionFileRecordPreview {
  scanned_chunks: number;
  sample_only: boolean;
  objects?: { name: string; count: number; rows: ProjectData[] }[] | null;
}

export interface ConstructionConfiguration {
  file_record_templates?: ConstructionFileRecordTemplate[];
  require_acceptance_before_publish?: boolean;
  language?: "zh-CN" | "en-US";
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

export interface ConstructionModelBudget {
  max_agent_tasks?: Integer;
  max_tokens?: Integer;
}

export interface ConstructionScopedWorkflowInput extends DraftRef {
  table_ids?: string[];
  file_refs?: ConstructionFileRef[];
  model_budget?: ConstructionModelBudget;
  retry_of?: string;
  wait_for_parsing?: boolean;
}

export interface ConstructionWorkflowInput extends ConstructionScopedWorkflowInput {
  file_extraction?: "concepts" | "instances";
  draft_update?: boolean;
  /** Read chosen rows of the concept table again. previewConceptReread shows what that reads. */
  reextract?: ConstructionConceptReread;
  drop_objects?: string[];
  concept_notes?: string;
  full_concept_extraction?: boolean;
  refresh_instances?: boolean;
  opinion?: string;
  delegate_concept_reads?: boolean;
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

export interface ConstructionTask extends ProjectData {
  id: string;
  kind: string;
  scope: string;
  round: number;
  draft_revision: Integer;
  status: string;
  started_at: Integer;
}

export interface ConstructionTaskListQuery {
  cursor?: string;
  limit?: number;
  operation?: string;
  status?: "queued" | "running" | "ready" | "attention" | "cancelled";
  round?: number;
  keyword?: string;
  has_problems?: boolean;
}

export interface ConstructionTaskPage {
  entries: ConstructionTask[];
  total: number;
  active_count: number;
  rounds: number[];
  next_cursor: string;
}

export interface ConstructionIssueAction {
  action: string;
  issue_revision: Integer;
  request_key: string;
  source_object_id?: string;
  reason?: string;
  run_ids?: string[];
  confirm_unsubmitted?: boolean;
}

export interface ConstructionConceptCorrection {
  kind: "object" | "relation";
  name: string;
  action: "rename" | "merge" | "downgrade" | "delete" | "confirm" | "add" | "edit_relation";
  concept_id?: string;
  target_concept_id?: string;
  target?: string;
  target_type_id?: string;
  definition?: string;
  relation?: ProjectData;
  evidence?: ProjectData[];
}

/** Rows of the concept table to read again. */
export interface ConstructionConceptReread {
  /** Keys of concepts and relations, at most 200. */
  concepts?: string[];
  instruction?: string;
  /** Read every page, not only those that mention the chosen classes. */
  full_text?: boolean;
}

export interface ConstructionConceptRereadPreview {
  files: (ConstructionFileRef & {
    name: string;
    objects?: string[];
    relations?: string[];
    parts: number;
    total: number;
    paged?: boolean;
  })[];
}

export interface ConstructionRecordChanges {
  object_id: string;
  name?: string;
  added: number;
  changed: number;
  removed: number;
  /** The previous records can be put back with undoConceptReread. */
  undo?: boolean;
  truncated?: boolean;
  records: {
    state: "added" | "changed" | "removed";
    name: string;
    fields?: { label: string; before?: string; after?: string }[];
    quote?: string;
    page?: number;
    file?: string;
  }[];
}

export interface ConstructionRecordQuery {
  offset?: number;
  /** At most 200. The server returns 50 when it is 0 or absent. */
  limit?: number;
  q?: string;
  /** List only what users edited, added or deleted. */
  edited?: boolean;
}

export type ConstructionRecordPropertyType = "string" | "integer" | "decimal" | "date" | "boolean";

export interface ConstructionRecordProperty {
  name: string;
  label: string;
  type: ConstructionRecordPropertyType;
  key?: boolean;
  fixed?: boolean;
  added?: boolean;
  extracted_label?: string;
  extracted_type?: ConstructionRecordPropertyType;
  lost?: number;
}

export interface ConstructionRecord {
  id: string;
  /** Absent for a record as extracted. */
  state?: "edited" | "added" | "deleted" | "missing";
  values: Record<string, string>;
  edited?: Record<string, { extracted: string; now?: string }>;
  source_chunk_id?: string;
  excerpts?: Record<string, { source?: string; chunk_id?: string; quote: string }[]>;
  quotes?: Record<
    string,
    {
      text: string;
      page?: number;
      chunk_id?: string;
    }
  >;
  file?: string;
  updated_at?: Integer;
}

export interface ConstructionRecordPage {
  object_id: string;
  name: string;
  properties: ConstructionRecordProperty[];
  deleted_properties?: ConstructionRecordProperty[];
  records: ConstructionRecord[];
  total: number;
  count: number;
  edited: number;
  /** Pass this revision with the next edit of these records or their properties. */
  revision: Integer;
}

export interface ConstructionRecordEdit {
  /** ID of the record. Omit it for an added one. */
  id?: string;
  action: "edit" | "add" | "delete" | "undo";
  /** An empty string clears a value, and null takes the extracted one again. */
  values?: Record<string, string | null>;
}

export interface ConstructionPropertyEdit {
  revision: Integer;
  action: "edit" | "add" | "delete" | "undo";
  /** Name of the property. Omit it for an added one. */
  name?: string;
  label?: string;
  type?: ConstructionRecordPropertyType;
}

export interface ConstructionLink {
  id: string;
  /** Absent for a link as extracted. */
  state?: "added" | "deleted" | "missing";
  source: { id: string; name: string };
  target: { id: string; name: string };
  quotes?: { text: string; page?: number; file?: string; chunk_id?: string }[];
  updated_at?: Integer;
}

export interface ConstructionLinkPage {
  relation_id: string;
  name: string;
  source: { object_id: string; name: string };
  target: { object_id: string; name: string };
  addable: boolean;
  links: ConstructionLink[];
  total: number;
  count: number;
  edited: number;
  missing?: number;
  /** Pass this revision with the next edit of these links. */
  revision: Integer;
}

export interface ConstructionLinkEdit {
  /** ID of the link. Omit it for an added one. */
  id?: string;
  action: "add" | "delete" | "undo";
  /** Record IDs at the two ends, for an added link. */
  source?: string;
  target?: string;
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

export type { ConstructionAssistantExecutionInput } from "../api/project-construction.js";

export interface ConstructionAssistantPlanInput {
  conversation_id: string;
  client_request_id: string;
  operation: string;
  parameters?: ProjectData;
  scope_mode?: "all" | "selected";
  table_ids?: string[];
  file_refs?: ConstructionFileRef[];
  opinion?: string;
  concept_notes?: string;
  full_concept_extraction?: boolean;
  wait_for_parsing?: boolean;
}

export interface ConstructionAssistantPlan extends ProjectData {
  id: string;
  operation: string;
  status: "pending" | "executing" | "accepted" | "failed" | "unknown" | "navigation";
  submission_id?: string;
  task_id?: string;
  error?: string;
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
        /** Build exactly the selected sources. Empty or omitted arrays select none of that kind. */
        startScopedWorkflow: (body: ConstructionScopedWorkflowInput) =>
          write<ConstructionWorkflow>("/workflow/scoped", body),
        /** Use the current execution ID, which can change on recovery. Completed files are preserved. */
        stopWorkflow: (workflowId: string) =>
          write<ConstructionWorkflow>("/workflow/stop", { workflow_id: workflowId }),
        listTasks: (query: ConstructionTaskListQuery = {}) =>
          read<ConstructionTaskPage>("/tasks", { ...query }),
        getTaskProgress: () => read("/tasks/progress"),
        getTask: (taskId: string) =>
          read<{ task: ConstructionTask; related: ConstructionTask[] }>(
            `/tasks/${projectSegment(taskId)}`,
          ),
        listTaskItems: (taskId: string, query?: { offset?: number; limit?: number }) =>
          read<Page<ProjectData> & { usage?: ProjectData }>(
            `/tasks/${projectSegment(taskId)}/items`,
            query,
          ),
        listTaskIssues: (taskId: string) =>
          read<{ entries: ProjectData[] }>(`/tasks/${projectSegment(taskId)}/issues`),
        getIssue: (issueId: string) => read(`/issues/${projectSegment(issueId)}`),
        listIssueActions: (issueId: string, query?: { offset?: number; limit?: number }) =>
          read<Page<ProjectData>>(`/issues/${projectSegment(issueId)}/actions`, query),
        applyIssueAction: (issueId: string, body: ConstructionIssueAction) =>
          write<{ issue: ProjectData; task_id?: string }>(
            `/issues/${projectSegment(issueId)}/actions`,
            body,
          ),
        applyIssueActions: (entries: (ConstructionIssueAction & { issue_id: string })[]) =>
          write<{ entries: { issue_id: string; task_id?: string; error?: string }[] }>(
            "/issues/actions",
            { entries },
          ),
        retryTask: (taskId: string) =>
          write(`/tasks/${projectSegment(taskId)}/retry`, undefined, {
            timeoutMs: validationTimeout,
          }),
        resolveSemanticSubmission: (
          taskId: string,
          body: { external_id?: string; confirm_unsubmitted?: boolean },
        ) => write(`/tasks/${projectSegment(taskId)}/semantic-resolution`, body),
        listSemanticUnderstanding: () =>
          read<{ entries: ProjectData[] }>("/semantic-understanding"),
        startSemanticUnderstanding: (resourceId: string) =>
          write("/semantic-understanding", { resource_id: resourceId }),
        startSemanticUnderstandingBatch: (resourceIds: string[]) =>
          write<{ entries: ProjectData[] }>("/semantic-understanding/batch", {
            resource_ids: resourceIds,
          }),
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
        rebindDraft: (body: DraftRef & { target_revision: Integer }) =>
          write("/delivery/draft/rebind", body),
        recheckPublishedVersion: (version: number) =>
          write("/delivery/published-verification", { version }, { timeoutMs: validationTimeout }),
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
        startAssistantExecution: (
          body: ConstructionAssistantExecutionInput,
          options?: Parameters<typeof streamConstructionAssistant>[3],
        ) => streamConstructionAssistant(ctx, `${base}/assistant/executions`, body, options),
        listAssistantVegaSources: (query: {
          kind: "catalog" | "table";
          keyword?: string;
          catalog_id?: string;
          limit?: number;
          cursor?: string;
        }) =>
          read<{ entries: ProjectData[]; total: number; next_cursor: string }>(
            "/assistant/vega-sources",
            query,
          ),
        prepareAssistantPlan: (body: ConstructionAssistantPlanInput) =>
          write<ConstructionAssistantPlan>("/assistant/plans", body),
        getAssistantPlan: (planId: string) =>
          read<ConstructionAssistantPlan>(`/assistant/plans/${projectSegment(planId)}`),
        executeAssistantPlan: (planId: string) =>
          write<ConstructionAssistantPlan>(
            `/assistant/plans/${projectSegment(planId)}/execute`,
            undefined,
          ),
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
        /** @deprecated Use changeFilePurposes to confirm a purpose on selected files. */
        suggestFilePurposes: async (_body: ConstructionFileRef): Promise<ProjectData> => {
          throw new InputError(
            "File purpose suggestion was retired. Use changeFilePurposes with the confirmed purpose.",
          );
        },
        changeFilePurposes: (body: {
          files: (Omit<ConstructionFileRef, "content_version_id"> & {
            content_version_id?: string;
          })[];
          target_purpose: "fact" | "guidance";
          updated_at: Integer;
        }) => write("/file-purposes", body, { timeoutMs: 70_000 }),
        previewFileRecordTemplate: (body: {
          template: ConstructionFileRecordTemplate | ProjectData;
          file?: ConstructionFileRef;
        }) =>
          write<ConstructionFileRecordPreview>("/file-record-template-preview", body, {
            timeoutMs: fileTimeout,
          }),
        listFileConcepts: () => read<ProjectData[] | null>("/file-concepts"),
        getFileVersionChanges: () => read("/file-version-changes"),
        getFileText: (
          file: ConstructionFileRef,
          options: { block_ids?: string[]; offset?: number; limit?: number } = {},
        ) =>
          read<ConstructionFileText>("/file-text", {
            base_id: projectSegment(file.base_id),
            file_id: projectSegment(file.file_id),
            content_version_id: file.content_version_id,
            block_ids: options.block_ids?.join(","),
            offset: options.offset,
            limit: options.limit,
          }),
        getFileConcepts: (file: ConstructionFileRef) =>
          read(
            `/file-concepts/${projectSegment(file.base_id)}/${projectSegment(file.file_id)}/${projectSegment(file.content_version_id)}`,
          ),
        /** Start a concept-extraction workflow for one pinned file version. */
        extractFileConcepts: async (body: ConstructionFileRef & Partial<DraftRef>) => {
          const { round, draft_revision, ...file } = body;
          if ((round === undefined) !== (draft_revision === undefined)) {
            throw new InputError("Supply round and draft_revision together, or omit both.");
          }
          const project =
            round === undefined || draft_revision === undefined
              ? await read<ConstructionProject>("")
              : undefined;
          return write<ConstructionWorkflow>("/workflow", {
            round: round ?? project?.round,
            draft_revision: draft_revision ?? project?.draft_revision,
            file_refs: [file],
            file_extraction: "concepts",
          });
        },
        getConcepts: (query?: { base_id: Integer; file_id: Integer }) =>
          read("/concepts", {
            base_id: query && projectSegment(query.base_id),
            file_id: query && projectSegment(query.file_id),
          }),
        saveConceptCorrections: (body: {
          revision: Integer;
          corrections: ConstructionConceptCorrection[];
        }) =>
          write<{ revision: Integer }>("/concept-corrections", body, { timeoutMs: fileTimeout }),
        undoConceptCorrection: (key: string, revision: Integer) =>
          write<{ revision: Integer }>(`/concept-corrections/${projectSegment(key)}`, undefined, {
            method: "DELETE",
            query: { revision: projectSegment(revision) },
          }),
        lockConcepts: (revision: Integer) =>
          write<{ revision: Integer }>("/concept-lock", { revision }, { timeoutMs: 70_000 }),
        unlockConcepts: (revision: Integer) =>
          write<{ revision: Integer }>("/concept-lock", undefined, {
            method: "DELETE",
            query: { revision: projectSegment(revision) },
          }),
        /** Show what reading rows of the concept table again reads. It starts nothing. */
        previewConceptReread: (body: ConstructionConceptReread = {}) =>
          write<ConstructionConceptRereadPreview>("/concept-rereads/preview", body),
        /** List what the last reading of an object type or a relation changed. */
        getRecordChanges: (typeId: string) =>
          read<ConstructionRecordChanges>(`/concept-rereads/${projectSegment(typeId)}`),
        /** Put back the records that a reading replaced. Changes the draft only. */
        undoConceptReread: (body: RevisionRef & { types: string[] }) =>
          write<ConstructionProject>("/concept-rereads/undo", body),
        listRecords: (objectId: string, query: ConstructionRecordQuery = {}) =>
          read<ConstructionRecordPage>(`/records/${projectSegment(objectId)}`, { ...query }),
        /** Save all edits or none. Fails with 409 when the records changed since the revision. */
        editRecords: (
          objectId: string,
          body: { revision: Integer; edits?: ConstructionRecordEdit[] },
        ) => write<{ revision: Integer }>(`/records/${projectSegment(objectId)}`, body),
        /** Edit, add, delete or restore one property of an object type's records. */
        editRecordProperty: (objectId: string, body: ConstructionPropertyEdit) =>
          write<{ revision: Integer }>(`/records/${projectSegment(objectId)}/properties`, body),
        listLinks: (relationId: string, query: ConstructionRecordQuery = {}) =>
          read<ConstructionLinkPage>(`/links/${projectSegment(relationId)}`, { ...query }),
        /** Save all edits or none. Fails with 409 when the links changed since the revision. */
        editLinks: (
          relationId: string,
          body: { revision: Integer; edits: ConstructionLinkEdit[] },
        ) => write<{ revision: Integer }>(`/links/${projectSegment(relationId)}`, body),
        buildFileModel: (body: ConstructionFileRef & RevisionRef) =>
          write<ConstructionProject>("/file-model", body, { timeoutMs: fileTimeout }),
        buildFileInstances: (
          body: ConstructionFileRef &
            RevisionRef & { quantity?: { object_id: string; property_id: string } },
        ) => write<ConstructionProject>("/file-instances", body),
        checkFileInstanceSources: (body: {
          file_refs: ConstructionFileRef[];
          refresh_instances?: boolean;
        }) =>
          write<{
            available: ConstructionFileRef[];
            already_extracted: ConstructionFileRef[];
            unavailable: ConstructionFileRef[];
          }>("/file-instances/check", body, { timeoutMs: fileTimeout }),
        repairFileObjectIdentity: (
          body: RevisionRef & {
            object_id: string;
            property_id: string;
            key_example: string;
            check_only?: boolean;
          },
        ) =>
          write<{ chunk_id: string; file_name: string; project?: ConstructionProject }>(
            "/file-object-identity",
            body,
          ),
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
