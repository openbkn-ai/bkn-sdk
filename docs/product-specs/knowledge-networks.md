# Knowledge networks (BKN)

## Goal

Work with Business Knowledge Networks: list/inspect networks, query their schema and instances, and move BKN packages between disk and the platform.

## BKN format

- BKN is defined by the upstream **BKN specification** (root `network.bkn`, subdirs `object_types/`, `relation_types/`, `action_types/`, `concept_groups/`; optional `CHECKSUM` inside the dir). Format parsing/validation is the spec's job — see [../references/bkn-spec-llms.txt](../references/bkn-spec-llms.txt).
- This SDK owns the **platform side**: HTTP push/pull, encoding detection + UTF-8 normalization on `.bkn`, packaging for upload.
- macOS packaging must set `COPYFILE_DISABLE=1` so `._*` metadata files don't break backend tar parsing.

## Cross-environment JSON migration

Export a full network on the source platform, then preview it against a target Vega catalog.

```sh
openbkn --base-url "$SOURCE_URL" --json bkn get "$SOURCE_NETWORK" --export > network.json
openbkn --base-url "$TARGET_URL" --json bkn migrate network.json "$TARGET_CATALOG" --id "$NEW_NETWORK"
```

Add `--mapping-file mapping.json` for a JSON object such as
`{"purchase_order":"target-resource-id"}`. Explicit mappings take priority. Otherwise,
the SDK looks for the exact exported resource name, then the object type name, within
the target catalog. It checks that the selected resource is active and enabled and
that the mapped columns and declared types match. Existing detached object types
require explicit mappings.

Add `--apply` to create a new network on `main`. Use `--name` if the exported name
already exists on the target. Missing, ambiguous, or incompatible resources leave
their object types detached. Review the report for each binding, including whether a
one-row query returned a row or an empty result. Binding and verification errors are
reported per object, and the CLI exits with status 1 for those errors and preflight
lookup failures during apply. The new network remains available for inspection.
The report also lists external action, logic property and relation dependencies that
need separate setup. Cypher logic properties retain their statements. A target that
has retired legacy tool or metric logic properties can reject their definitions.
Such definitions appear in the preview, so they can be converted before apply.
SDK callers can use `client.kn.migrate(definition, options)`.

## User-visible behavior

- `openbkn bkn object-metric validate <kn-id>` validates an unsaved Object Metric V1 definition. The SDK's `kn.objectMetricValidate` returns `{ valid, issues, output_shape }`; a completed `valid: false` result does not throw, and the CLI exits with code 1. Malformed or empty responses are rejected. The canonical endpoint is `/object-metrics/validate`.
- `bkn business-rule` and `client.kn.businessRules(knId)` build and maintain the business rules of a network (Professional). They belong to the network rather than a version, so a change takes effect without a publish. The server replaces every field on update; the CLI reads the rule first and sends back the fields not given, with the revision it read, so a concurrent change is a 409. Links change only through `link` / `unlink`. `record-conversion` notes what a rule was turned into, and `set-review` turns rule review on or off.
- `bkn business-term` and `client.kn.businessTerms(knId)` do the same for the glossary (Professional). `import` takes a JSON array, sends it in batches of 5000 under one import ID, reports rows by their position in the array and exits 1 when a row fails. `update` keeps the fields not given; the platform has no read of a single term and no term revision, so the CLI finds the term through the list and the last write wins.
- The SDK and the CLI cover every public operation of the concept model, the dynamic model, business rules and glossary terms. `test/contracts/modelling-api.json` is a snapshot of the operations and parameters the platform documents, taken by `scripts/capture-modelling-contract.mjs <bkn-foundry> <openbkn-ee>` (`--check` reports a stale one); `test/unit/modelling-contract.test.ts` runs one command per operation and fails when an operation or a parameter is neither sent nor excluded with a reason. It also fails when the snapshot was not taken for the current package version, so every release starts with a new one.
- A write to the draft of a versioned network (`--branch draft`) says what it was based on: `--if-match` with the revision of the definition for an update, that or `--expected-draft-revision` for a delete, `--expected-draft-revision` for an import. The platform answers 428 when it is missing and 409 when it is stale; the SDK fills in neither. A write that does not name the draft is published at once, or refused with 409 while the draft has unpublished changes.
- Reads of definitions take `--kn-version running|draft|<n>` instead of `--branch`, and `--draft-revision` with `draft`. Naming both is refused before a request.
- `object-type|relation-type|action-type|risk-type search` tunnels a condition over POST with `X-HTTP-Method-Override: GET`. `… validate` and `validate-network` check definitions on the platform, save nothing and exit 1 when the answer has `valid: false`.
- `version enable|publish --background` asks for an answer within five seconds and needs `--idempotency-key`; `version operation <kn-id> <idempotency-key>` reads the outcome.
- `business-rule suggest|extract|convert`, `business-term suggest|extract|define`, `object-metric suggest` and `action-type suggest-inputs` (`kn.drafting(knId)` in the SDK) let a model propose definitions. They save nothing. A run that ends without a proposal throws `DraftRunError` with the reason the platform gave. They need a user account and a chat model on the platform; one run takes a text of up to 20,000 characters.
- The public Object Metric V1 authoring schema and examples are available offline through `object-metric schema` and `object-metric example <kind>`. The deployed registry is available through `object-metric capabilities`; `preview` checks the output schema. The SDK ships generated definition types and versioned-network read selectors and update/delete preconditions.
- Object Metrics V1 use one-draft-per-version authoring. Create or update a draft, validate the saved version, then publish that exact version. Published versions are immutable. Metrics aggregate an instance set; per-instance metric queries and metric-backed logical-property bindings are not supported. `object-metric query` requires a positive `--metric-version` and forwards only runtime query choices; `trial` evaluates an unpublished `{definition, query}` without persisting it.
- The SDK query contract uses `group_by` on the wire, selecting only refs declared by the published definition's `query_capabilities.analysis_dimensions`. It exposes the recursive `predicate` / `group` filter AST, final-value HAVING, ordering, stateless pagination, bucket selection, and participant drill-through. The Python OSDK accepts `analysis_dimensions` as a compatibility keyword but serializes it as `group_by`.
- `object-metric list` is paginated; callers looking up a metric ID must inspect `total_count` and advance `--offset` with `--limit` (maximum 500). Omitting `--limit` uses the backend default rather than fetching every metric.
- Object-type reads may omit `data_properties` when no data properties exist. SDK reads preserve omission; local package validation, query field validation, and push-integrity checks treat omission as no data properties. An explicitly malformed property list remains invalid.
- `openbkn bkn list` — networks (default limit 30; `--limit` takes 1–1000 or -1 for all, checked before sending).
- `openbkn bkn create <name> [--branch b]` sends the branch in both the query and the body (the backend reads the query, default `main`); `--import-mode normal|overwrite|ignore`, `--no-strict-mode` and `--binding-policy preserve|detach` map to their query flags. `update` takes `--branch`, `--import-mode` and `--no-strict-mode`; `delete` takes `--branch`.
- Write modes on other bkn-backend writes follow their contracts: `object-type`/`relation-type create` and `concept-group create` take `--import-mode` and `--no-strict-mode`; `concept-group update` and `add-members` take `--no-strict-mode`. Object Metrics V1 do not use the old import or strict-mode flags. Every concept-group and action-schedule write and read, and `relation-type-paths`, take `--branch`. A flag left unset is not sent, so the backend default applies.
- `action-log list` refuses `--limit` above 1000 and `--keyword` above 128 characters; `action-log get` refuses `--results-limit` above 1000 and `--results-offset + --results-limit` above 10000 (the backend's own limit default of 100 counts when omitted). `capability list --metadata-type` is `openapi | function`.
- `relation-type-paths` passes the body `direction` through unchanged. The backend accepts `forward | backward | bidirectional` and refuses `reverse` with 400 (verified live), although the contract's enum lists `reverse`. It keeps sending `X-HTTP-Method-Override: GET`, which the backend requires though the spec does not declare it.
- `bkn cypher` answers and action-schedule reads are parsed keeping integers past 2^53 exact (raw row values; instance identities a schedule writes back).
- `openbkn bkn get <id> [--branch b] [--detail-level full|summary]` — one network; `detail_level` per the contract (`summary` = concept ids and names); on 0.1.5 deploys it only changes the answer together with `--export`, and even then summary still carries full definitions (openbkn-ai/bkn-foundry#1632).
- `openbkn bkn resources [--keyword s]` — BKN-backend resources (knowledge networks); always sends `resource_type=knowledge_network`, which the backend requires (without it the answer is empty).
- `openbkn bkn search <id> <query>` accepts a quoted query beginning with `-`
  without requiring a preceding `--` separator. A query shaped like a long flag
  (`--rerankk`) is refused as an unknown option unless it follows `--`.
- Search budgets `--max-object-types` and `--max-instances` are positive whole
  numbers; omit them to leave the platform defaults unchanged.
- `openbkn bkn query <id> ...` — query object types / instances (default limit 50).
- `openbkn bkn push <dir>` / `openbkn bkn pull <id>` — upload/download a BKN package; optional encoding detection (`--no-detect-encoding`, `--source-encoding`). `push` passes `--import-mode normal|overwrite|ignore|replace`, `--strict-mode` / `--no-strict-mode` and `--binding-policy preserve|detach` to the import. When omitted, the archive endpoint preserves its historical `overwrite` + non-strict behavior; use `--strict-mode` to require complete definitions and dependency validation. `overwrite` updates an existing concept with the same id; reusing an existing name with a different id remains a conflict in `overwrite` and `ignore` modes. Import mode controls the knowledge-network model; declared capabilities are resolved and mounted independently after model processing, even when `ignore` leaves an existing model unchanged.
- `push --import-mode replace` makes the network equal to the package: the platform overwrites, then deletes the definitions, group members and capability bindings the package leaves out, in one transaction. `overwrite` deletes no definition, but an object type in the package leaves every concept group where the package does not list it. Before a replace the CLI downloads the target branch, compares it with the directory and lists every loss and group change on stderr; when something would be lost and `--yes` is absent it uploads nothing and exits 2. `--overwrite-changes` lets it discard the unpublished changes of a versioned network, which the list does not show. In the SDK, `kn.push(dir, { importMode: "replace", onReplace })` passes the same list to `onReplace`, which throws to stop the push; without the callback the push goes ahead.
- Legacy schema creates (`object-type`/`relation-type`/`action-type create`) send `X-HTTP-Method-Override: POST` with an `{entries:[…]}` body; Object Metrics V1 send a single definition without an override header. Ontology-query reads tunnelled over POST (`object-type query`, `action-type query`, `subgraph`) send `X-HTTP-Method-Override: GET`.
- `object-type query` defaults to one page (`paging_mode: "single"`). To paginate, send `paging_mode: "cursor"` on the first request and every continuation. Keep the query unchanged and pass the previous `paging.next_cursor` in the body as `cursor`. Restart from the first page if pagination began with the old implicit mode.
- `action-log list` pages by `--search-after`. Its conversation filters are `--from-conversation` and `--from-interaction`, because `--conversation-id` and `--interaction-id` are global flags that name the Trace context of the command itself. `concept-group list` and `action-schedule list` return every row unless `--limit` is given (the backend's own default of 10 would truncate silently).
- Comma-joined ids in list-valued paths (`object-type`/`relation-type`/`action-type get`, `object-type`/`relation-type delete`, `concept-group remove-members`, `action-schedule delete`) are encoded one by one with the commas kept literal; an empty list is refused before any request. Object Metrics V1 get/delete take one ID and an explicit version when required.
- An object type's `### Data Properties` table may include an optional `Mask Rule`
  column containing one compact JSON object. The supported discriminated rules
  are `fixed`, `partial`, and `email` for string-like properties; `round` for
  numeric properties; and `date_granularity` for date/time properties. Legacy
  tables without this column remain valid.
- `bkn push` validates mask-rule JSON, required parameters, bounds, property-type
  compatibility, and kind-specific fields before packaging or making a network
  request. `bkn pull` preserves the `.bkn` payload unchanged.
- `bkn push --new-datasets [--catalog-id id]` (SDK `kn.push(dir, { newDatasets,
  catalogId })`) sends `new_datasets=true` and `catalog_id`: the platform creates
  and binds a Dataset for each object type that has no data, and answers with
  `datasets` (`id`, `name`, `catalog_id`, `object_type_id`, …). The rules and the
  choice of the catalog are the platform's; the CLI only refuses `--catalog-id` without
  `--new-datasets`. A platform that does not know the parameter ignores it, so an
  answer without `datasets` adds a warning to stderr and `integrity_warnings`.
  Without the option, an object type the package gives no `Data Source` keeps its
  binding, except with `--binding-policy detach` or `--import-mode replace`.
- `bkn object-type deletion-impact` (SDK `kn.objectTypeData(knId, otId).deletionImpact()`)
  reads what a deletion affects: relation types, action types and the bound Dataset with its
  rows. `bkn data-usages <resource-id>` (`kn.dataResourceUsages`) lists the object and relation
  types that use a data resource. A deletion keeps the Dataset. `object-type delete
  --delete-dataset` (`deleteDataset`) deletes it too; without `--yes` the CLI prints the impact
  on stderr, deletes nothing and exits 2, because rows cannot be restored. The object type goes
  first, so an answer without `dataset.deleted` (the Dataset is kept, or the platform does not
  know the parameter) adds a warning and exits 1.
- The CLI `bkn push` reads the target branch's visible object-type list before and
  after import. It warns on stderr, naming an object type and property, when a
  `data_source` binding disappears/changes or `condition_operations` are lost.
  With `--binding-policy detach` a dropped binding is the requested outcome: an
  object type whose `data_source` is gone after push, and the index operators
  that went with it, produce no warning (a binding changed to another resource,
  or an object type that disappeared, still warns).
  The list is filtered by the current user's `view_detail` permission, so this
  check cannot cover object types the user cannot see. A `data_source` with a
  `type` but no `id` (the contract requires only `type`) reads as unbound rather
  than stopping the push. An entry without a
  `data_properties` key (the backend omits an empty list) has no properties.
  The raw import response gains `integrity_warnings` only when warnings exist;
  scripts using `--json` can check the same result. A 404 before upload means
  there is no previous branch to compare. A 401/403 before upload warns
  `integrity not verified: <reason>` (stderr in the CLI, `integrity_warnings` in
  the result) and the upload proceeds unverified. Other pre-upload read failures
  (malformed list, 5xx) stop the push; a post-upload read failure is reported explicitly because the import
  may already have succeeded. Programmatic `kn.push` callers can opt into this
  check with `verifyIntegrity: true`.
- `bkn validate` checks the physical Markdown rows in structured table sections
  that the backend imports (including `metrics/`), reporting the relative file
  path and line for missing leading pipes, misaligned columns, or an incomplete
  physical row. Ordinary prose directly after a complete table is accepted,
  as the backend parser accepts it. Description sections, `network.bkn`, and `risk_types/` tables
  remain prose. `bkn push` rejects these errors before packaging.
  The backend treats even `\|` as a column separator, so table cell text must
  use a different character in place of a pipe and stay on one physical line.
  Structured table rows must stay contiguous. `Logic Properties` must use either
  a flat table or `####` property subsections; mixing them drops the flat rows.
- `bkn_start_interaction` always carries `question`, `agent_name`
  (`openbkn-sdk` unless `ClientOptions.agentName` says otherwise; at most 128
  characters, checked locally) and `conversation_mode`: `new` without a
  conversation ID, `continue` with one. The SDK speaks only the contract's two
  lifecycle tools (`bkn_start_interaction` / `bkn_finish_interaction`) and never
  sends `operation_key`. If that handshake fails, the SDK surfaces the lifecycle error and
  does not send an uncontexted business request.
- The dedicated `context query-object-instance` command and SDK wrapper reject
  unknown top-level argument keys, extra `filters[]` / `sort[]` keys, and
  misspelled nested condition keys before opening an MCP session. Each filter
  requires `field`, `op`, and `value`; `condition` and `filters` cannot be combined
  because the backend ignores `filters` when `condition` is present. The query
  defaults to one page. For continuation, set `paging_mode: "cursor"` on every
  request, including the first, and pass back the previous response's opaque
  `cursor`. Keep the original query and starting `offset`. The wrapper ignores
  the retired `search_after` field. To migrate a script that uses it, restart
  from the first page with explicit cursor mode. An explicit `kn_id` must match
  the network being queried.
  Each sort item requires `field` and an
  `asc` or `desc` direction. A composite condition uses `sub_conditions`; vector
  search uses `condition.operation=knn`. `properties` must be an array of nonblank field
  names. When a nonempty `properties` list is supplied, the dedicated wrapper
  reads the object-type schema once through BKN REST and rejects names absent
  from its data properties before sending the MCP query. Logic properties use
  `get-logic-properties` instead. A hidden or
  unreadable schema also stops the query. Calls without `properties` do not add
  this read; `--dry-run` previews the MCP tool arguments before any schema read
  or session handshake and sends no request. The generic `context tool-call` remains
  a raw MCP path.
- `context explore-subgraph` and `context query-instance-subgraph` read a single
  page of starting objects per request. For exploration, pass `offset` in `--args`
  and set the page size with `--limit`. For relation paths, select each starting
  page with the corresponding `object_types[0].offset` and `object_types[0].limit`.
  `is_sorted` and optional `warnings` describe the current batch of starting
  objects. They appear at the top level for exploration and in each `entries[i]`
  for relation paths. `is_sorted` is `false` for API Resources or when the source
  omits its sorting status. An API Resource with a nonempty `sort` reports a
  warning that it ignored the requested sort.

## Index building (via Catalog BuildTask — no KN-level build)

There is **no KN-level build**. The legacy `bkn build` (a `job_type:"full"` job under `bkn-backend/.../jobs`) is removed and not reimplemented. Index / instance data is produced by **Catalog BuildTasks** at resource granularity — `POST /build-tasks` with config on the task. See [vega.md](vega.md) → *Index build (BuildTask)*.

A KN is the schema/ontology layer; it **references** already-built Catalog resources and does not own a build lifecycle. Rationale: KN→Catalog is one-to-many and the data layer must build independently of the schema layer — driving builds from a KN verb would invert the layering and be ambiguous.

`bkn create-from-catalog` binds each catalog table to the Vega resource discovery already created for it (physical resources are no longer created through REST), then creates the KN and its object types (each OT bound to a resource). It never configures or starts index builds; update the Resource schema/index configuration, then create a BuildTask through `openbkn vega resource build`.

## SDK touchpoints

- `resources/knowledge-networks.ts` over `api/knowledge-networks.ts`, `api/ontology-query.ts`.
- Context loading (retrieval + ranking + compression for agents) lives alongside: `resources/context-loader.ts`.
- Build is **not** here — it lives in `resources/vega.ts` (Catalog resource build).

## Edge cases

- Large networks: paginate; never load full instance sets into memory.
- Dynamic ontology-query values, action-type lists, and object/relation/action
  schema item details preserve unsafe decimal integers as native `bigint` in
  the SDK and CLI. This includes nested action parameter constants used in
  read-modify-write workflows. CLI JSON bodies preserve those literals on the
  request path; use `stringifyBigIntJSON()` instead of native `JSON.stringify()`
  when serializing a result. A JavaScript `number` that was already rounded
  before reaching the SDK cannot be recovered.
- Push of a non-normalized `.bkn` with non-UTF-8 content must warn or normalize per flags.
- Re-push should be idempotent.

## Local index query controls

Instance and subgraph reads use `ignoreLocalIndex` (`--ignore-local-index` in the CLI,
`ignore_local_index` on the wire). The default uses an available table resource local
index; true bypasses it and queries the original source. Full-text and vector
conditions cannot execute on that source channel and return 400 with guidance.
Object responses report Vega's actual `query_source` as `local_index` or `source`;
page continuation always follows the cursor.

These names require the Foundry #844 cleanup and the SDK update to roll out together.
`ignoringStoreCache` / `--ignoring-store-cache` / `ignoring_store_cache` and
`search_from_index` are removed without aliases. Restart pre-upgrade cursors.

The CLI uses `--metric-version` to distinguish an immutable metric version from the root `--version` / `-V` SDK version flag. Global options remain valid before or after a command. SDK method options and HTTP query parameters remain named `version`.
