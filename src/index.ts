// Copyright (c) 2026 OpenBKN. All rights reserved.
// Licensed under the Apache License, Version 2.0. See the LICENSE file in the project root.

/**
 * @openbkn/bkn-sdk — library entry.
 * Re-exports the client factory, resource namespaces, and shared types.
 * No external side effects on import; required runtime APIs are validated synchronously.
 */
export { createAuthenticatedClient, createClient, type BknClient } from "./client.js";
export type {
  AccountPasswordAuth,
  AuthenticatedClientOptions,
  ClientOptions,
  DataPropertyDefinition,
  DataPropertyMaskRule,
  DateGranularityMaskRule,
  EmailMaskRule,
  FixedMaskRule,
  PartialMaskRule,
  RefreshableTokens,
  RequestContext,
  RoundMaskRule,
} from "./types.js";
export * as oauth from "./resources/oauth.js";
export { EditionRequiredError, EditionRequiredToolError } from "./api/edition.js";
export { DEFAULT_LIST_LIMIT, DEFAULT_QUERY_LIMIT } from "./types.js";
export {
  HttpError,
  InputError,
  NonJsonResponseError,
  ToolError,
  WaitTimeoutError,
} from "./utils/errors.js";
// The shape `kn.createFromCatalog` stamps onto a failure
// that left a knowledge network behind. Documented as part of what they throw,
// so it has to be nameable from the package, not just inside it.
export type { PartialKnMarked } from "./resources/bkn-create.js";
export type {
  ListNotificationsInput,
  Notification,
  NotificationAction,
  NotificationFilter,
  NotificationList,
  NotificationSummary,
  NotificationsUpdated,
} from "./api/notifications.js";
export {
  Decimal,
  parseBigIntJSON,
  parsePreciseJSON,
  stringifyBigIntJSON,
} from "./utils/json-bigint.js";
// A long-lived embedder opens managed interactions the same way the CLI does,
// and needs the same way to hand them back.
export { releaseLifecycleSessions } from "./api/lifecycle.js";
export type { BknContext } from "./api/lifecycle.js";
export type { RetryNotice, Transport } from "./api/tls.js";
export {
  ManagedTrace,
  type BknBusinessContext,
  type ConversationStrategy,
  type ManagedCompletionInput,
  type ManagedInteractionScope,
  type ManagedOperationCall,
  type ManagedOperationInput,
  type ManagedOperationResult,
  type ManagedTraceOptions,
  type SupportCandidate,
} from "./managed-trace.js";
export {
  type CapabilityProfile,
  type ClaimSupport,
  type CloseConversationInput,
  type ConversationPage,
  type CreateNewConversationGenerationInput,
  type EnsureConversationInput,
  type EnsureOperationInput,
  type EvidenceDurability,
  type EvidenceReference,
  type ExpectedOperation,
  type ExpectedReceipt,
  type FinishOperationAttemptInput,
  type InteractionCompletionInput,
  type LifecycleError,
  type LifecycleErrorCode,
  type LifecycleErrorEnvelope,
  type LifecycleOwner,
  type LifecycleBusinessRef,
  type ListConversationsQuery,
  type ManagedClaim,
  type ManagedConversation,
  type ManagedInteraction,
  type ManagedOperation,
  type OperationReceipt,
  type OperationCallFact,
  type OperationCallFactPage,
  type OperationResult,
  type OperationProtocol,
  type PayloadEnvelope,
  type PayloadMode,
  type ResumeConversationInput,
  type RetryOperationAttemptInput,
  type StartInteractionInput,
  type TraceLifecycleApi,
  traceLifecycleApi,
} from "./api/trace-lifecycle.js";

// Resource namespaces (advanced: use with a resolved RequestContext).
export { admin } from "./resources/admin.js";
export type {
  ApplyRowFilterPolicyInput,
  PatchRowFilterPolicyInput,
  RowFilterAvailableField,
  RowFilterCondition,
  RowFilterExplanation,
  RowFilterOperator,
  RowFilterPolicy,
  RowFilterPolicySource,
  RowFilterPredicate,
  RowFilterRelation,
  RowFilterSnapshot,
  RowFilterSubject,
  RowFilterSubjectType,
  RowFilterTarget,
  RowFilterValue,
  RowFilterValueType,
} from "./api/safe.js";
export { context } from "./resources/context-loader.js";
export {
  ManagedToolError,
  type ManagedToolResult,
  type SchemaConceptKind,
  type SchemaFieldScope,
  type SearchSchemaOptions,
  type SearchSchemaScope,
  type ToolCallOptions,
  type ToolReceipt,
} from "./api/context-loader.js";
export { kn } from "./resources/knowledge-networks.js";
export type {
  KnowledgeNetworkMigrationReport,
  MigrateKnowledgeNetworkOptions,
  MigrationObjectReport,
} from "./resources/bkn-migration.js";
export type {
  ListObjectMetricsOptions,
  ObjectMetricCondition,
  ObjectMetricConditionGroup,
  ObjectMetricData,
  ObjectMetricDataEntry,
  ObjectMetricDrillThrough,
  ObjectMetricDrillThroughRequest,
  ObjectMetricHaving,
  ObjectMetricLiteralOperand,
  ObjectMetricOperand,
  ObjectMetricOptions,
  ObjectMetricReadOptions,
  ObjectMetricWriteOptions,
  ObjectMetricUpdateOptions,
  ObjectMetricOrderBy,
  ObjectMetricPredicate,
  ObjectMetricPropertyOperand,
  ObjectMetricPropertyRef,
  ObjectMetricQuery,
  ObjectMetricTimeRange,
  ObjectMetricTrial,
  ObjectMetricValidationResult,
  ObjectMetricVersionOptions,
} from "./api/object-metrics.js";
export { models } from "./resources/models.js";
export {
  ModelStreamError,
  type ChatMessage,
  type ChatOptions,
  type ChatStreamOptions,
  type ChatStreamChunk,
  type ChatTool,
} from "./api/model-chat.js";
export { resources } from "./resources/resources.js";
export { skills } from "./resources/skills.js";
export { functions } from "./resources/functions.js";
export { mcp } from "./resources/mcp.js";
export { platform } from "./resources/platform.js";
export type { PlatformInfo } from "./api/platform.js";
export type {
  ListMcpServerToolsOptions,
  ListMcpServersOptions,
  MCPServerConfig,
} from "./api/mcp.js";
export { FunctionAiGenerationType } from "./api/functions.js";
export type {
  DependencyInfo,
  ExecuteFunctionOptions,
  FunctionAiGenerationRequest,
  FunctionDefinition,
  FunctionExecuteResult,
  GenerateFunctionOptions,
  ParameterDef,
} from "./api/functions.js";
export { toolboxes } from "./resources/toolboxes.js";
export type {
  CreateToolOptions,
  CreateToolboxOptions,
  GlobalParameter,
  ImpexMode,
  ImpexType,
  ToolBoxInfo,
  ToolInvokeEnvelope,
  ToolMetadataType,
  UpdateToolOptions,
} from "./api/toolboxes.js";
export { trace } from "./resources/trace.js";
export { vega } from "./resources/vega.js";

// Auth is store-backed (pre-token), so it is a standalone namespace.
export * as auth from "./resources/auth.js";

export type {
  GraphPage,
  TraceExecutionSummary,
  TraceGraphEdge,
  TraceGraphNode,
  TraceGraphResponse,
} from "./api/trace.js";

// Skill execution + file-read types are part of the public contract.
export type {
  ExecuteSkillOptions,
  ListItemOperation,
  SkillContentResponse,
  SkillExecutionResult,
  SkillFileEntry,
  SkillInfo,
  SkillSource,
  SkillReadFileResponse,
  SkillResponseMode,
  SkillView,
  UpdateSkillMetadataRequest,
} from "./api/skills.js";
export type { SkillViewOptions } from "./resources/skills.js";
export type { SkillChild, SkillDirChild, SkillFileChild } from "./utils/skill-tree.js";

// Vega build types are part of the public contract.
export type {
  BuildMode,
  BuildTask,
  BuildTaskExecuteType,
  BuildTaskKeys,
  BuildTaskSort,
  BuildTaskStatus,
  BuildTaskSummary,
  BatchCatalogsResponse,
  Catalog,
  CatalogConnectorTypeStat,
  CatalogConnectorTypeStatsResponse,
  CatalogSummary,
  CatalogConnectionTestRequest,
  CatalogConnectionTestResult,
  CatalogDeletionBlocker,
  CatalogDeletionImpact,
  CatalogDeletionTaskImpact,
  CatalogHealthCheckSchedule,
  CatalogHealthCheckScheduleConfig,
  CatalogHealthCheckScheduleMode,
  CatalogHealthCheckScheduleRequest,
  CatalogHealthCheckStatus,
  CatalogHealthStatus,
  CatalogWriteOptions,
  CatalogRef,
  ConnectorCategory,
  ConnectorFieldConfig,
  ConnectorMode,
  ConnectorType,
  ConnectorTypeSummary,
  CreateBuildTaskRequest,
  CreateCatalogRequest,
  DeleteCatalogOptions,
  DeleteCatalogResult,
  DslRawQueryRequest,
  QueryPagingMode,
  ListBuildTasksOptions,
  ListBuildTasksResponse,
  ListCatalogsResponse,
  ListConnectorTypesOptions,
  ListConnectorTypesResponse,
  IndexCapabilities,
  RawQueryContinuationRequest,
  RawQueryPaging,
  RawQueryRequest,
  SqlRawQueryRequest,
  SortDirection,
  UpdateCatalogRequest,
} from "./api/vega.js";

export type {
  CreateDiscoverScheduleRequest,
  DeleteDiscoverTasksOptions,
  DiscoverResourceFailure,
  DiscoverResult,
  DiscoverSchedule,
  DiscoverStrategy,
  DiscoverTask,
  DiscoverTaskSummary,
  ListDiscoverSchedulesOptions,
  ListDiscoverSchedulesResponse,
  ListDiscoverTasksOptions,
  ListDiscoverTasksResponse,
  UpdateDiscoverScheduleRequest,
  VegaAccountInfo,
  VegaTaskStatus,
} from "./api/vega-discovery.js";

export type {
  ApplySemanticUnderstandingTaskRequest,
  CreateSemanticUnderstandingTaskRequest,
  DeleteSemanticUnderstandingTasksOptions,
  ListSemanticUnderstandingTasksOptions,
  ListSemanticUnderstandingTasksResponse,
  SemanticUnderstandingApplyMode,
  SemanticUnderstandingScope,
  SemanticUnderstandingTask,
  SemanticUnderstandingTaskSummary,
} from "./api/vega-semantic.js";

export type {
  APIPreviewDefinition,
  APIResourcePreview,
  BatchResourcesResponse,
  CompositeLogicalViewDefinition,
  CompositeViewResourceNode,
  CreateResourceRequest,
  DerivedLogicalViewDefinition,
  DerivedResourcePreview,
  LogicalViewOutputProperty,
  SQLQueryViewDefinition,
  SQLQueryViewProperty,
  ResourcePreview,
  PreviewAPIResourceRequest,
  PreviewResourceOptions,
  PreviewResourceRequest,
  DeleteResourceOptions,
  ListResourcesOptions,
  ListResourcesResponse,
  QueryResourceOptions,
  QueryResourceResponse,
  PropertyFeature,
  Resource,
  ResourceIndexConfig,
  ResourceProperty,
  ResourcePropertyUpdate,
  ResourceRef,
  ResourceSummary,
  ResourceCategory,
  ResourceDataPaging,
  ResourceDocument,
  ResourceLocalStatus,
  ResourceStatus,
  UpdateResourceOptions,
} from "./api/resources.js";

// Low-level escape hatch for endpoints not yet wrapped.
export { request } from "./api/http.js";
export { resolveContext } from "./config/resolve.js";

export { evals } from "./resources/evals.js";
export { EVAL_OPERATIONS, type EvalOperation } from "./api/eval-operations.js";
export type { EvalOperationBodies, EvalRunScope, EvalRunPlanSchedule } from "./api/eval-inputs.js";
export type {
  EvalExternalAgent,
  EvalExternalStartInput,
  EvalExternalRunInput,
  EvalExternalSubmission,
  EvalExternalRun,
  EvalExternalTask,
  EvalExternalSuitePage,
  EvalOperationInput,
  EvalQuery,
  EvalRequestOptions,
} from "./api/evals.js";

export type {
  APICatalogConfig,
  APIDefinition,
  APICondition,
  APIValidationInput,
  APIPagingRule,
  APIJSONValue,
  CatalogVariable,
  ExactNumber,
  HTTPConstructionNode,
  HTTPQueryParameter,
  HTTPRequestDefinition,
  HTTPResponseDefinition,
  HTTPOperationDefinition,
  JSONSchema,
} from "./api/api-definition.js";

export { knowledgeBase, project } from "./resources/documents.js";
export type {
  ConceptCoverage,
  KnowledgeBaseResponse,
  ProjectModelExtraction,
} from "./resources/documents.js";
export type {
  ConstructionAssistantInput,
  ConstructionAssistantExecutionInput,
  ConstructionAssistantPlan,
  ConstructionAssistantPlanInput,
  ConstructionBuildInput,
  ConstructionConfiguration,
  ConstructionConceptCorrection,
  ConstructionConceptReread,
  ConstructionConceptRereadPreview,
  ConstructionDelivery,
  ConstructionDimension,
  ConstructionDimensionInput,
  ConstructionFileRef,
  ConstructionFileText,
  ConstructionFileRecordTemplate,
  ConstructionFileRecordPreview,
  ConstructionIssueAction,
  ConstructionLink,
  ConstructionLinkEdit,
  ConstructionLinkPage,
  ConstructionModel,
  ConstructionModelBudget,
  ConstructionPackage,
  ConstructionProject,
  ConstructionProjectListQuery,
  ConstructionPropertyEdit,
  ConstructionPublishInput,
  ConstructionRecord,
  ConstructionRecordChanges,
  ConstructionRecordEdit,
  ConstructionRecordPage,
  ConstructionRecordProperty,
  ConstructionRecordPropertyType,
  ConstructionRecordQuery,
  ConstructionRelease,
  ConstructionScenarios,
  ConstructionScopedWorkflowInput,
  ConstructionTask,
  ConstructionTaskListQuery,
  ConstructionTaskPage,
  ConstructionValidationInput,
  ConstructionWorkflow,
  ConstructionWorkflowInput,
  CreateConstructionProject,
} from "./resources/project-construction.js";
export type {
  ConstructionAssistantEvent,
  ConstructionAssistantStreamOptions,
} from "./api/project-construction.js";
export type {
  AgentEntry,
  AnalysisInput,
  AnalysisKind,
  AnalysisList,
  AnalysisListOptions,
  AnalysisResult,
  AppCard,
  EntryApp,
  GraphAnalysis,
  UpdateAnalysisInput,
} from "./api/workshop.js";
export type * from "./api/business-rules.js";
export type * from "./api/business-terms.js";
export type { ActionTypeList } from "./api/knowledge-networks.js";
export type { DraftWriteOptions, KnReadOptions } from "./api/bkn-backend.js";
export type * from "./api/kn-modelling.js";
export { DraftRunError } from "./api/kn-drafting.js";
export type {
  BusinessKnowledgeDraftRequest,
  DraftResult,
  HandlingInputsDraftRequest,
  MetricDraftRequest,
} from "./api/kn-drafting.js";

export type * from "./api/object-metric-definition.js";
export {
  getObjectMetricAuthoringSchema,
  getObjectMetricExample,
  type ObjectMetricKind,
  type ObjectMetricDraftInput,
} from "./api/object-metric-authoring.js";

export type {
  DataPermissionLevel,
  DataPermissionBaseOperation,
  DataPermissionNamespace,
  DataPermissionObjectMapping,
  DataPermissionRelationPath,
  ValidateDataPermissionRelationInput,
  DataPermissionTemplate,
  DataPermissionSelector,
  DataPermissionBinding,
  DataPermissionConfiguration,
  DataPermissionDraft,
  DataPermissionDirectory,
  DataPermissionModel,
  SaveDataPermissionDraftInput,
  PublishDataPermissionInput,
  PreviewDataPermissionInput,
  DataPermissionPreview,
  PublishedDataPermissions,
} from "./api/data-permissions.js";
