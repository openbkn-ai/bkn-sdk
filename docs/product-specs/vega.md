# Vega (data catalog / observability)

## Goal

Browse the Vega catalog — data sources, views, atomic views, connector types — and run health checks.

## User-visible behavior

- `openbkn vega catalog list` — catalog entries (limit 30); `openbkn vega catalog resources <id>` — resources under an entry.
- `openbkn vega catalog test-connection-config --connector-type <type> --connector-config <json>` — test an unsaved physical Catalog configuration without creating or updating a Catalog.
- `openbkn vega catalog test-connection <id>` — synchronously test the persisted configuration and inspect the returned `success` business result.
- `openbkn vega catalog health <id>` — read the latest typed health status for one Catalog.
- `openbkn vega catalog create --built-in` — create a built-in (logical) Catalog; it takes no `--connector-type`/`--connector-config`. `enabled` is always sent (`false` unless `--enabled`).
- `openbkn vega catalog update <id> [fields]` — reads the Catalog and sends the full PUT with only the given fields changed; `--expected-update-time` defaults to the `update_time` just read.
- `openbkn vega index-capabilities` — available local-index fulltext analyzers and their check time, through the published Vega API. A deployment without the endpoint answers 404 with a version/route hint. Legacy null or omitted analyzer lists are normalized to an empty list.
- `openbkn vega resource query <id>` / `openbkn resource query <id>` — identical flags: `--filter`, `--sort field[:asc|desc],…`, `--output-fields`, `--limit`, `--offset`, `--paging-mode`, `--keep-alive-sec` (60–3600), `--need-total`, `--binary-mode metadata|content`, `--ignore-local-index`; `--cursor` alone for a continuation.
  `--need-total` requests a count when available. The response includes a confirmed zero as `total_count: 0` and omits an unavailable total.
- Enum, boolean and range flags (`catalog list --type/--enabled/--health-check-status/--sort/--direction`, `resource list --category/--status/--sort/--direction`, `build-task list --mode`, `--keep-alive-sec`, discover-schedule `--start-time/--end-time ≥ 0`) are validated before any request.
- `openbkn vega catalog health-check-schedule <id>` / `set-health-check-schedule <id>` — read or fully update a physical Catalog's independent schedule.
- `openbkn vega catalog delete <id> --dry-run` — preview the resources, associated task records,
  running blockers, and schedules affected by deletion. Task impacts use `will_delete`
  for all associated records (including pending and terminal history), and `blocking`
  for tasks preventing deletion. Omit `--dry-run` to perform the real deletion, which
  rechecks blockers and cascades task-record deletion; it does not retain cancelled history.
  This requires the matching SDK/Studio contract; clients expecting `will_cancel`
  must be upgraded with this correction. Backend deletion behavior is unchanged.
- `openbkn vega resource list|get|create|update|delete` — manage Resources; `discover <id>` refreshes one physical resource's metadata, and `enable|disable <id>` changes only its enabled state.
- A raw `PUT /resources/{id}` requires a JSON body `id` that exactly matches the URL ID. For `PUT /resources/orders`, send `{"id":"orders","name":"Orders","expected_update_time":1234567890000}` using the last read `update_time`. A missing or empty `id` returns HTTP 400 (`VegaBackend.InvalidParameter.ID`), and a mismatch returns HTTP 409 with the same error code. The typed SDK and `openbkn vega resource update <id>` add the body `id` from the resource ID supplied by the caller.
- Resource lifecycle `status` is server-managed. Typed creation and metadata updates have no status parameter and omit it on the wire, even if an untyped caller supplies that extra property. Raw create/update calls retain their pass-through behavior. Backends implementing Foundry #3374 ignore unknown request fields, including `status`, without a special validation error: creation initializes `active`, and metadata updates preserve the saved lifecycle. Reads remain compatible with older or future status values. Use `enable` / `disable` to control whether a Resource is enabled.
- `openbkn vega resource delete <ids...> --only-if-stale` and `openbkn resource delete <id> --only-if-stale` delete only resources that are stale and source-missing. The Vega command also accepts `--ignore-missing`, but the two flags cannot both be set.
- `openbkn vega discover-schedule …` — create/list/get/update/delete discovery schedules and enable or disable them explicitly. Full updates require the current `catalog_id`, `enabled`, `strategy`, both time-window bounds, and `--expected-update-time` for optimistic locking.
- `openbkn vega discover-task list|get|delete` — inspect and clean up discovery-task history; list accepts `--resource-id`. Tasks expose a read-only `queue_priority` and cannot be sorted by it.
- `openbkn vega semantic-task create|list|get|apply|delete` — manage semantic-understanding task lifecycles. Catalog-scope creation remains temporarily unavailable.
- To review before writing, create a Resource task with `--apply-mode dry_run`, inspect it with `semantic-task get <task-id>`, then run `semantic-task apply <task-id> --apply-mode fill_empty|force`. The apply action uses the saved result without another model invocation; it requires an explicit write strategy and a backend implementing `POST /semantic-understanding-tasks/{id}/apply`. The original task mode remains `dry_run`, while `apply_detail_json` records the actual strategy. A successful application sets `applied=true` even when no Resource metadata changes; inspect the application details for modifications or the no-change reason. Repeating an already-applied task does not write again, and applying with a different strategy requires a new task. The SDK preserves the server's response and never marks failed requests applied. Global CLI `--dry-run` instead previews a request and sends nothing, including task creation or application.
- Saved-result application requires Catalog `task_manage` and Resource `modify` permission, completion, the original confidence threshold, and a matching schema fingerprint including field attributes. `force` does not bypass confidence or schema checks. Historical tasks use the stored snapshot normally: missing/null/empty attributes are equivalent, but missing historical attributes cannot match nonempty current ones. A schema mismatch or a lower desired threshold requires creating a new task. The SDK leaves these checks authoritative on the server.
- Semantic task creation accepts SDK `language: "zh-CN" | "en-US"` / CLI `--language`. Omission uses the backend request language, then the default language configured when deploying the server. The effective language is saved in the task input and applies to newly generated business names, descriptions and natural-language warnings; technical identifiers and application modes are unchanged. This requires a backend implementing the explicit language contract; older backends may ignore the field.
- `openbkn vega resource document-*` — create and upsert one dataset document at a time; reads and deletes accept one or more document IDs, with optional `--ignore-missing`. `document-delete-filter <resource-id>` accepts exactly one of `--filter '<json>'` (a native Vega `filter_condition`) or `--selector '<json>'` (an equality selector).
- Health / inspection: connector-type listing and health checks across catalog resources.
- Index build → see **Index build (BuildTask)** below. This is the platform's build task; it replaces the removed KN-level `bkn build` (see [knowledge-networks.md](knowledge-networks.md)).

## Index build (BuildTask)

Building a resource's index is a **BuildTask** — `POST /build-tasks` with a
`CreateBuildTaskRequest`. Index configuration belongs to `PUT /resources/{id}`;
`resource update` saves it, while `resource build` only creates a task that
snapshots the already-saved configuration.

Table Resources support full, incremental, and key-scoped builds. Read-only API
Resources, query views, and composite views support full builds. Before building
one of these, save one or more public fields in `index_config.primary_key_fields`.
Set any field index features in `schema_definition[].features`. An API build
uses only saved parameter settings. Derived views use the source Resource's index.

`CreateBuildTaskRequest`:

| Field | Required | CLI flag | Meaning |
| ----- | -------- | -------- | ------- |
| `resource_id` | ✅ | `<resource-id>` (positional) | Which resource to build |
| `mode` | ✅ | fixed to `batch` | Build mode; streaming is not currently supported |
| `execute_type` | — | `--execute-type incremental\|full\|keys` | Batch execution type; defaults to `full` |
| `keys` | Required for `keys` | `--keys '<json>'` | Nonempty array of objects matching the resource's complete `primary_key_fields`; only for `execute_type=keys` |

A `keys` build reconciles selected rows with the source in the published,
writable index without advancing scan cursors. It requires a backend that
supports `execute_type=keys`. Vega validates key names and values against
the resource schema. For integer primary keys outside JavaScript's safe
range, use `bigint` in the SDK. The CLI preserves large integer literals
when parsing `--keys`. To use `incremental`, first finish a full build with the
current incremental fields so the resource has a valid baseline. An empty
baseline is rejected with `VegaBackend.BuildTask.IncrementalBaselineUnavailable`.

CLI:

- `openbkn vega resource update <resource-id> --schema-definition '<json>' --index-config '<json>'` — replace Resource schema/features and index configuration through the canonical Resource update API. Keyword defaults use `index_config.default_keyword_ignore_above` (1–8191, default 256).
- For metadata-only Table and Dataset updates, supply only the metadata changes. The SDK and CLI leave the saved schema and index configuration on the server.
- `openbkn vega resource build <resource-id> [--execute-type incremental|full] [--wait] [--timeout <s>]` — create a batch BuildTask without changing Resource configuration. Omit `--execute-type` or use `--execute-type full` for API Resources, query views, and composite views.
- `openbkn vega resource build <resource-id> --execute-type keys --keys '[{"tenant_id":"warehouse","order_id":42}]'` — reconcile specific keys with the source. Add `--wait` to wait for the task.
- `openbkn vega build-task get <task-id> [--wait] [--timeout <s>]` — read task progress and, for a key task, the stored `keys`. With `--json`, large integer keys print as exact JSON number literals. A document is counted only after all required index processing, including vectorization, succeeds.
- `--wait` on either build or get reports progress on stderr and exits non-zero when the task fails, stops, or the wait times out. `--timeout 0` waits without a polling deadline; status requests retain their HTTP timeout. A timed-out task keeps running on the server.
- `openbkn vega build-task list --status pending,running` — filter by one or
  more statuses; the SDK sends repeated `status` query parameters. Use
  `--sort create_time|start_time|finish_time|last_progress_time` and
  `--direction asc|desc` for ordering.
- `openbkn vega build-task start <task-id> [--reset]` — `--reset` is only for full tasks. Restarting a key task re-reads the same requested keys from the source. `build-task stop|delete` manage the remaining lifecycle.

**Field searchability is separate** — declared on the resource property schema via
`feature_type` (`keyword` | `fulltext` | `vector`). The Resource configuration
determines what is indexed; the BuildTask uses its snapshot.

## SDK touchpoints

- `resources/vega.ts` over `api/vega.ts`. BuildTask create/status map to `POST /build-tasks` and `GET /build-tasks/{id}`. The create response contains only `id`. Status returns task state, its persisted `execute_type`, and the stored, deduplicated `keys` for a key task. The SDK reads integer keys as `number` within the safe range and `bigint` outside it. Other task types and older backends can omit `keys`. The task list does not return `keys`.
- `vega.testCatalogConnectionConfig(request)` calls `POST /catalogs/test-connection`; it never persists a Catalog or health state.
- `vega.testCatalogConnection(id)` calls the persisted-Catalog endpoint. Both connection-test methods return `{ success, message? }`; `success: false` is a completed probe, not an HTTP failure.
- `vega.createCatalog(request, { allowUnhealthy })` accepts an optional `healthCheckSchedule`, always sends `enabled`, and for `builtIn: true` (`built_in`) omits `connector_type`/`connector_config` (rejecting them client-side). `vega.updateCatalog(id, patch, { allowUnhealthy })` reads the Catalog, overlays the patch, and issues the backend's full PUT with the path ID injected; `expectedUpdateTime` defaults to the read `update_time`. `connector_config` is sent only when the patch carries it.
- Catalog `connectorConfig` / `connector_config` remains a connector-specific record. HTTP login responses use `login_request.response = { content_type: "application/json", statuses: { [status]: { description, schema, headers? } } }`, with one response-level media type, a nonempty description per status, and an object or boolean JSON Schema. Headers belong to each status; there are no common headers or inheritance. The SDK forwards this shape without narrowing Draft 2020-12 schemas to Studio's basic type controls. Callers must supply the wrapper; the SDK does not lift per-status media types, convert the removed `content.application/json.schema` layer, or dual-write old structures. Backend validation remains authoritative; Resource response definitions are outside this Catalog change.
- `vega.catalogHealthCheckSchedule(id)` and `vega.updateCatalogHealthCheckSchedule(id, request)` use the dedicated GET/PUT endpoint. Modes are `inherit`, `enabled`, and `disabled`; only `enabled` accepts `cronExpr`. Schedule updates require `expectedUpdateTime` from the latest response.
- `resource.update` reads the current Resource before issuing the backend's full PUT and automatically sends its `update_time` as `expected_update_time`. An explicit `expectedUpdateTime` overrides the freshly read value. `indexConfig` and `schemaDefinition` are updated only through this method.
- `resource.delete(idOrIds, { onlyIfStale: true })` sends `only_if_stale=true`. The server rejects the entire batch unless every resource is stale and has `last_discover_status=missing`; omitting the option preserves ordinary deletion. `onlyIfStale` and `ignoreMissing` cannot both be true.
- Catalog and Resource list/get/create responses are typed at the HTTP boundary. List responses use summary types and omit detail-only JSON fields; detail GETs preserve the backend batch envelope (`{ entries }`), and their `update_time` values can be passed directly to optimistic updates.
- Resource detail responses may include `row_count` when an exact count is available and `estimated_row_count` when only a source estimate is available. Both are optional `number | bigint` values: integers outside JavaScript's safe integer range are preserved as `bigint`, including counts in `source_metadata`. Exact statistics are independent top-level resource fields backed by dedicated columns; never infer them from legacy `source_metadata.properties`. Unknown counts and collection times are omitted, while zero remains a valid count. Source estimates still refresh with discovery, and Dataset counts remain live reads. Prefer `row_count` when both are present. CLI JSON output preserves the original integer literals; SDK callers must use a bigint-aware serializer instead of plain `JSON.stringify` when counts may be large.
- `vega.discoverSchedules`, `get/create/update/deleteDiscoverSchedule`, and the enable/disable actions cover the full DiscoverSchedule contract. Schedule updates require `catalogId`, `enabled`, `startTime`, `endTime`, `strategy`, and `expectedUpdateTime`, mapped to the backend's strict replacement fields.
- `vega.discoverCatalog`, `discoverResource`, `discoverTasks`, `getDiscoverTask`, and `deleteDiscoverTasks` cover asynchronous manual triggering plus task history. Catalog discovery accepts an optional strategy; resource discovery accepts an optional `{ strategy: "full_sync" | "count_only" }` body and defaults to metadata discovery. Catalogs and schedules also accept `count_only` for exact counts of existing source tables and views, including PostgreSQL materialized views (without refreshing their contents). Resource detail and summary schemas preserve `last_discover_time`; `row_count`, `estimated_row_count`, and `row_count_time` are detail-only and are not declared on resource summaries; discovery results preserve optional `skipped_count`. Exact counts use the existing asynchronous task endpoints. Resource-level tasks include `resource_id` and a read-only `queue_priority`; list filtering accepts `resourceId` but priority is not a sort input. `vega.create/semanticUnderstandingTasks/get/apply/deleteSemanticUnderstandingTask(s)` cover semantic task lifecycles; `vega.applySemanticUnderstandingTask(id, { applyMode: "fill_empty" | "force" })` applies a saved dry-run result.
- `resource.query` accepts `binaryMode` and `ignoreLocalIndex` on the initial request only (never with `cursor`); responses may carry `query_source` (`local_index` | `source`). `resource.createDocument` rejects a document carrying `_id`.
- Filter operators `like` and `not_like` use full SQL LIKE patterns: `%` matches any string, `_` matches one character, and a backslash escapes the following character. `abc` matches exactly `abc`; substring matching requires `%abc%`. A trailing unpaired backslash is invalid. SDK and CLI preserve the pattern unchanged and leave validation to Vega.
- Vega rejects an empty string (`""`) as the query value of `like`, `not_like`, `regex`, `prefix`, `not_prefix`, `match`, `match_phrase`, and `multi_match`. This is a structured-filter input constraint: whitespace-only strings and nonempty patterns such as `%` or `.*` are not empty and are not trimmed. Equality, inequality, and set membership may still query empty strings; `contain`/`not_contain` array members are unchanged. SDK and CLI forward all values unchanged and propagate Vega's HTTP 400 validation error instead of dropping or rewriting a condition. Existing saved empty search conditions must be edited explicitly; the clients do not migrate them.
- `resource.update` strips the server-written `config.dimension` from vector features before the PUT.
- For Query View and Composite View updates, omitting a field's `features` preserves
  its saved features when the public name and type match. An explicit array replaces
  the feature list. Use an empty array to clear custom features and let Vega apply
  the required defaults.
- Preserve the public `name` of each existing field when updating a non-view Resource schema. Logical views define output names through their view definitions.
- Resource fields expose `filterable` independently of projection and index features. Detail reads preserve Vega's effective boolean, including explicit `false`, without computing another type default in the SDK. Create requests other than query and composite views may omit it; updates that provide `schemaDefinition` require every field to declare a boolean `filterable` (`ResourcePropertyUpdate`). CLI `--schema-definition` enforces the same requirement. On unrelated updates, Table, Dataset, and other categories accepting an omitted Schema leave the saved Schema on the server. Field-mapped LogicalView updates require a complete Schema, so they preserve the read Schema only when every field includes a boolean flag. If an older response omits any flag or the required Schema, the SDK throws an `InputError` after GET and before PUT, asking for a complete explicit `schemaDefinition` or a compatible backend. An explicit complete `schemaDefinition` remains usable over an incomplete older read response. The SDK and CLI validate the flag shape and forward boolean enable requests unchanged. Backend connector and LIM capability errors are returned through the existing HTTP error mechanism.
- `vega.getIndexCapabilities` calls the published `GET /index-capabilities` endpoint and returns `{ fulltext_analyzers: [{ id }], checked_at }`.
- `resource.create` is the typed creation API for user-creatable `dataset` and `logical_view` resources. A field-mapped derived logical view requires `logicalType: "derived"`, `logicalViewDefinition.source_resource_id`, and at least one schema field with `name`, `original_name`, and `type`; the server generates its source metadata. `resource.query`, `createDocument`, `upsertDocument`, `getDocuments`, `deleteDocuments`, `deleteDocumentsBySelector`, and `deleteDocumentsByFilter` cover ResourceData. `deleteDocumentsBySelector` turns each selector field into an equality condition; `deleteDocumentsByFilter` accepts a native Vega `filter_condition`. Dynamic document reads retain unsafe integers as native `bigint`; CLI document JSON and filter input preserve them on the request path too.
- A custom SQL logical view uses `category: "logical_view"`, `logicalType: "query"`, and `logicalViewDefinition: { query_format: "sql", query }`. Preview the draft and supply the returned `schema_definition` as `schemaDefinition` on create and update, or as `--schema-definition` in the CLI. Keep column names, types, and order, and set the business name (`display_name`), description, and boolean `filterable` as needed. Vega resolves source IDs and verifies the output after deriving it from SQL again. An output mismatch returns HTTP 409 with `VegaBackend.LogicalView.SchemaMismatch`. Preview again before retrying. A query can join or union eligible inputs within one physical catalog, use constants and scalar expressions, and filter rows with WHERE. Aggregate expressions remain outside the saved definition. Metadata-only updates retain the original SQL. The SDK drops cached `source_resource_ids` from definitions sent for create, update, or preview. Resource details can include `source_resources` with each direct source's `id` and an optional current `name`.
- A composite logical view uses `category: "logical_view"`, `logicalType: "composite"`, and a `CompositeLogicalViewDefinition`. Choose `inner_join`, `left_join`, `union`, or `union_all` as the root operation. Its inputs are physical table resources in the same catalog. Each input projects ordered `{ source_field, output_field }` pairs. A Join uses `left`, `right`, and `on`; a Union has two or more `inputs` aligned by output name and position. The root and inputs can carry fixed `filter_condition` objects. Preview and submit the complete confirmed schema on every create or update. Existing definitions and `source_resources` are available from resource details. The CLI uses `--logical-type composite` for creation. This requires a backend implementing openbkn-ee #1442.
- Preview derived, query, and composite drafts with `client.resource.preview(draft)` or `openbkn vega resource preview --data '<draft-json>'` on Professional. Both accept a complete Vega draft. For `logical_type: "derived"`, supply `logical_view_definition.source_resource_id`, an optional fixed `filter_condition`, and the non-empty `schema_definition` in the configured field order. Each mapping requires `name`, `display_name`, `original_name`, and `type`. The source must be a Table or Index resource in the same catalog. Query and composite drafts infer output fields, so omit `schema_definition` or send `null`. Add `id` to preview an edit. A draft can be unnamed, and preview ignores an optional `expected_update_time`. Preview returns `schema_definition` even with zero rows, and at most 20 sample rows. Binary values use `{ mode: "metadata", byte_length }`, and top-level JSON null is returned as `null`. If Vega returns HTTP 429 during preview or save validation, retry the operation after query capacity becomes available.
- The same preview command accepts API resource drafts with `category: "api"`, `api_effect_type: "read"`, and `catalog_id` on a compatible Professional backend. A new draft requires `api_definition.request` and can omit the response contract and `schema_definition`. Use `id` without `api_definition` to preview a saved operation with the current draft's mapping and sample parameters. Optional `api_validation` in the preview draft carries a filter and single-page paging. The preview separates observed HTTP status and media type in `api_preview` from the candidate `api_definition.response`, mapped fields, and rows. If `api_preview.state` is `choose_result_rows`, select a path for the observed status in `api_definition.response.statuses` and preview again. Use an empty `result_rows` to select the root. A `provide_schema` outcome asks for an explicit schema or a more representative sample. Review the candidate response contract and field mapping before saving through `resource.create` or `resource.update`; use `--json` in the CLI to extract them. The preview sends no Resource write. Exact candidate schema numbers are preserved by default, and `--precise-numbers` also retains exact decimals in sample rows.
- Resource list filtering uses the protocol field `schema` and `catalogId`, mapped to `catalog_id` on the wire. `enabled` and `lastDiscoverStatus` map to `enabled` and `last_discover_status` (`error`, `missing`, `new`, `restored`, `unchanged`, or `updated`). A Resource's `enabled` state is independent of its `active`, `deprecated`, or `stale` discovery status. Use `resource.enable` or `resource.disable` to change it. `resource.update` sends editable fields, the Resource ID, and the optimistic-lock version. The saved Resource determines its catalog, category, view type, API effect, and enabled state.
- Resource list and detail responses can report `local_status=readonly` after a primary key change. The published index can still serve queries. A full build must publish a replacement before incremental builds can resume.
- `vega.deleteCatalog(id, { dryRun: true })` returns a typed
  `CatalogDeletionImpact`; `vega.deleteCatalog(id)` performs the real deletion
  and returns `undefined`.
- Vega dynamic-data responses (`vega.sql()` and resource previews) preserve
  integers outside JavaScript's safe range as native `bigint`. Other JSON
  numbers remain `number`. Use the exported `stringifyBigIntJSON()` helper
  instead of native `JSON.stringify()` when serializing a result containing
  `bigint`.

## Edge cases

- Preview is bounded (limit 50); never stream full datasets.
- Health checks summarize per-resource status; a partial failure is reported per resource, not as a single opaque error.
- Catalog connection probes have a 60-second SDK timeout. Writes and connection tests are never automatically retried.
- Health-check schedules exist only for physical Catalogs. The Catalog list/get responses do not embed them.
- DiscoverSchedule PUT is a strict replacement. Callers must send the unchanged `catalogId`, current `enabled`, `strategy`, and both time-window bounds (`0` means unbounded); enable/disable transitions use the action methods.
- Pending or running discovery/semantic tasks cannot be deleted. Batch task deletion is transactional and supports `ignoreMissing`; dataset document deletion by ID is best-effort instead.
- ResourceData write/delete/single-document operations apply only to `category=dataset`. Delete-by-filter requires a non-empty selector or Vega filter condition; the CLI requires exactly one of `--filter` and `--selector`.
- Custom health-check Cron expressions must not run more frequently than hourly; the backend remains the authority for validating the expression.
- Each build submission can create a separate task. Repeating a `keys` build reconciles the selected keys again. The transport retries writes only when the connection was never made; inspect task state through `build-task get`. See [RELIABILITY](../RELIABILITY.md#retries).
- BuildTask statuses are `pending`, `running`, `stopping`, `stopped`,
  `completed`, `failed`, and `cancelled`. Start accepts only `stopped` or
  `failed`; stop accepts only `pending` or `running`. Waits end on `completed`,
  `failed`, `stopped`, or `cancelled` and read only `status`; responses type
  `status`/`mode`/`execute_type` as strings so an unknown value keeps polling
  instead of failing the parse.
- `bkn create-from-catalog` reads table columns from each Resource's
  `schema_definition` (`name`, `original_type` then `type`), falling back to
  `source_metadata.columns` only when that is empty; primary keys come from
  `index_config.primary_key_fields`, falling back to legacy key flags and then
  row sampling. It pages `/resources` by offset until `total_count`, since that
  endpoint documents no `-1`.
- Streaming BuildTasks are not currently supported. A failed Table batch task resumes by default. Use `build-task start <task-id> --reset` to restart a full Table build from the beginning. API, query view, and composite view full builds restart from the beginning on retry.
- A deletion preflight is advisory. A later real deletion can still return a
  conflict if task or resource state changes between the two requests.
- `openbkn --json` emits native BIGINT values as unquoted JSON number literals.
  Downstream JavaScript must use a bigint-aware parser; ordinary `JSON.parse`
  is not precision-safe for these values.

## API Resource consumers (Foundry #3089)

The shared contract is maintained in the [API Resource implementation design](https://github.com/openbkn-ai/bkn-docs/blob/main/docs/foundry/vega/design/issue-2776-generic-api-catalog-resource-implementation-design.md).
API execution requires the compatible Professional-edition backend and EE extension; the SDK propagates edition and permission denials.

- `APICatalogConfig`, `APIDefinition`, HTTP construction/response types and `APIValidationInput` are exported. Variable `sensitive` may be omitted or null (the backend treats either as false); explicit true/false values are preserved. Catalog management keeps the existing CRUD/test routes; a Catalog test verifies transport/login, while a saved Resource is tested through `resource.query`.
- `resource.create({ category: "api", apiEffectType: "read", apiDefinition, schemaDefinition, ... })` uses the existing create endpoint. `resource.update(id, { apiDefinition, schemaDefinition, validation })` uses optimistic replacement. `validation` carries only temporary `filter_condition` and single-page `paging`; it never supplies a destination, credentials or arbitrary business payload. The SDK sends the input as `api_validation`. Creation and definition/mapping changes perform a real upstream read before the backend saves them. Metadata-only API updates omit `api_definition` and `schema_definition`, preserving stored definitions and protected variables.
- For an ordinary API field, send the response key as both `name` and `original_name`, including literal keys such as `metrics.cpu`. For `_id` and `_score`, send the response key on first publication and keep the system-assigned `name` on updates. Use `display_name` for business labels.
- API preview drafts for `resource.preview` and `vega resource preview --data` use `api_validation`. A draft containing `validation` is rejected with an `InputError` before any HTTP request.
- `openbkn vega resource create --category api --api-definition '<json>' --schema-definition '<json>' [--api-validation '<json>']` exposes the same contract. Update accepts `--api-definition` and `--api-validation`. Both commands send `--api-validation` as `api_validation`. The read effect is fixed to `read` (an explicitly supplied `--api-effect-type` must also be `read`).
- `resource.query(id, { paging: null, preciseNumbers: true })` omits pagination for unpaged API Resources. `paging: {}` lets Vega use the saved Resource defaults; `{ offset, limit }` requests one independent page. Explicit paging offsets and limits must be nonnegative JavaScript safe integers; larger integer literals are rejected before HTTP rather than rounded. Explicit `paging` cannot be combined with legacy `limit`, `offset`, `pagingMode`, `keepAliveSec` or `cursor`. It does not add cursor sessions or automatic traversal. Existing query calls retain their default limit 50.
- CLI `resource query` and `vega resource query` accept `--paging null`, `--paging '{}'`, or `--paging '{"offset":30,"limit":30}'`. `--precise-numbers` applies lossless parsing to filter input and query output. The existing routes and business entry point are unchanged.
- For HTTP Catalogs, CLI `--connector-config` preserves exact business numbers in variables and login definitions. Updates use the saved connector type when `--connector-type` is omitted. HTTP transport options and success status codes use the existing integer serialization.
- Exact decimals are constructed as `new Decimal("1234567890123456.78")`, with `toString()`. Decimal rejects implicit floating conversion and serializes as an unquoted JSON number. `parsePreciseJSON` uses native source-text access: fractional/exponent tokens become Decimal, unsafe integer literals become bigint, safe integers stay number and quoted numbers stay strings. `stringifyBigIntJSON` handles both Decimal and bigint. Enable exact fraction decoding on `resource.query`, `resource.preview`, `resource.get`, and `vega.getCatalog` with `preciseNumbers: true`. The corresponding CLI commands accept `--precise-numbers`. Definition/Schema CLI inputs and internal schema-preserving updates always retain exact numeric tokens. Precision lost before calling the SDK cannot be recovered; construct decimals from text rather than JavaScript number literals.
- Resource detail reads return native fractional numbers by default. When loading a saved derived or composite view for editing, pass `{ preciseNumbers: true }` to `resource.get` to preserve numeric literals in fixed filters and field metadata. This option also covers source metadata and API definitions. Fixed metadata such as counts, timestamps, and index settings retains the default numeric types.
- Preview responses preserve exact numeric literals in `schema_definition`. A derived preview also returns the source field bindings required by `resource.create`. Pass `{ preciseNumbers: true }` to `resource.preview` for exact fractional values in sample rows, which otherwise use native numbers.
- Dry-run previews print exact decimal and bigint JSON literals, redact sensitive `api_definition.variables` and Catalog variables, and preserve the names in `api_definition.request.headers` while redacting every configured value. Dry-run sends no HTTP request.

Focused mocked tests cover these contracts. Real Kingdee/GitHub calls, final knowledge-network JSON, coordinated release versions and remote CI remain integration acceptance work; unit results do not establish upstream availability.
