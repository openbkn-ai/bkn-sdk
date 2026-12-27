# Quality scorecard

Phase 2 toolchain landed. Each criterion cites a concrete repo signal; write **TBD** when none exists. Do not invent numbers.

| Criterion | Target | Signal / status |
| --------- | ------ | --------------- |
| Typecheck | `tsc --noEmit` clean | ✅ `tsconfig.json` (strict + `noUncheckedIndexedAccess`); `npm run typecheck` clean |
| Unit tests | green, no external deps | ✅ `npm test` is the release gate. Per-domain mocked-fetch UT includes ContextLoader receipt parsing, automatic lifecycle injection, identity-partitioned transport/catalog caches, CLI receipt JSON output, and privacy-safe lifecycle diagnostics; live LLM-judge test gated behind `BKN_JUDGE_LIVE=1` |
| Command coverage | every platform domain implemented | ✅ Full command tree implemented. Highlights: full admin org/user/role CRUD + reset-password (thrift + RSA), bkn push/pull/validate/create-from-catalog/relation-type-paths, agent chat (SSE) + skill members, model streaming + CRUD, skill zip register/download/install + republish, toolbox/tool upload + export/import, context MCP (incl. layer-2/3), trace diagnose (symbolic + LLM rubric + synthesizer) + scan + eval-set + schema-validate, explore (bkn+vega). Intentional deferrals only: operator `auth` (→ top-level auth) and table output (JSON default) — see tech-debt |
| Live validation | read commands work vs real backend | ✅ Validated on the deployed VM across rounds. This round live-verified: admin org get/members, user get/roles; bkn push/pull round-trip (CHECKSUM/SKILL.md/network.bkn); `model llm chat --stream` (qwen3.6-plus streamed a real reply). Caught+fixed 4 earlier bugs (`-k`, vega base path, model `size`, toolbox `/list`); this round corrected admin user/org-get to thrift after REST 400/404 |
| Lint + format | `biome check` clean | ✅ `biome.json`; `npm run lint` (biome + tsc) clean |
| E2E | separate entry, runs vs real backend | `test/e2e/live-smoke.sh` drives read paths; write-gated `test/e2e/live-write.sh` validates the ContextLoader `--receipt` envelope and same-identity authorized Receipt readback. Both are excluded from `vitest run` (`vitest.config.ts`) and run by hand. Two-identity denial plus response-drop exactly-once remains an approved-target release gate, not a mocked claim. |
| Quality Eval | SDK management + unified MCP participant flow | `client.evals` covers 48 network management operations and 5 participant calls; the two browser-only plan OAuth operations are outside the catalogue. `openbkn eval` supports resource discovery, rule preview/save, Suite creation and Run preflight, start and results. Dynamic management responses are `unknown`; Eval protocol and CLI unit tests are mocked. |
| Docs freshness | spec updated in same PR as behavior | Enforced by review; see [PLANS.md](PLANS.md) workflows |
| CI | lint + test on PR | ✅ `.github/workflows/ci.yml` on push to `main` + all PRs: `check:deps` (own step, legible failure), `lint`, `test`, `build`. Release via `.github/workflows/release.yml` (OIDC Trusted Publishing + provenance) |

Update this table as each signal changes (e.g. live-parity count as commands are filled in).

## Dependency audit (2026-10-13 working-tree verification)

- Removed unused `csv-parse`; raised the supported dependency floors to
  `js-yaml ^4.3.2` and `undici ^8.10.2`. The lockfile resolves `js-yaml 4.3.2`,
  `undici 8.11.2`, `nanoid 3.3.20`, `postcss 8.5.30`, and `source-map-js 1.2.2`.
- After Owner confirmation, upgraded Vitest to 4.1.11 and added an esbuild
  `^0.28.1` override (resolved 0.28.2). Full `npm audit --json` and production-only
  audit report zero vulnerabilities. tsup's declared compatibility range still
  excludes esbuild 0.28; see the tech debt tracker for override maintenance.
- `npm run lint`, `npm run check:version`, `npm test` (1260 passed, one optional
  live test skipped), and `npm run build` passed. A clean install, full lint/test,
  and build also passed on Node 22.19.0 after the major migration. The packed
  working-tree CLI ran and the SDK imported on that floor; its installed dependency tree
  also audited with zero vulnerabilities. These results do not change the
  already published `0.2.0-rc.1` artifact.

## CLI reliability regression coverage

- The 0.3.0 alignment covers the construction project route contract at EE
  `5923990a` and the Vega and BKN query contracts at Foundry `efb106b5c`.
  Regression checks exercise explicit source scope, pinned file extraction
  workflows, task and issue operations, assistant terminal events, graph
  analysis revision and idempotency semantics, MCP network settings, saved
  logical view SQL, Dataset-derived JSON values and temporal keys. Python
  construction readers share the updated project and edition contracts.

- Project construction wire tests cover configuration, workflow and file revision fields,
  validation and publication separation, explicit retry, and assistant history. The Python
  OSDK tests cover authenticated reads and exact large identifiers.

- Project CLI tests check pinned file selection, exact large identifiers, stale and duplicate
  input rejection, model budgets, workflow stops and validation dimensions. SDK wire tests
  confirm the original text query preserves the file version, block IDs and character offset.

- Python OSDK generator tests check that the installed runtime satisfies the emitted default version range and can import the generated package.

- `python/tests/test_query.py` verifies that `count()` returns a confirmed zero and raises `BknError` when the query omits its total.

- `test/unit/resources.test.ts` checks typed creation exposes no lifecycle status parameter and ignores extra status properties without sending them, including `active`, `null`, `undefined`, and unsupported values. Metadata updates omit server-managed status even for unknown read values, and raw creation preserves the caller's body. Compile-time assertions keep the creation type aligned with Foundry #3374, whose public creation and update requests ignore unknown fields: new Resources start active, while metadata updates preserve lifecycle status.

- Custom SQL view tests cover full resource draft preview, Binary metadata, JSON null, opt-in exact decimal values, and creation and update with the confirmed output schema. Writes preserve column order, editable metadata, and explicit false filterability, and reject a missing or malformed schema. Other regressions cover omission of built-in status and cached dependency IDs on create, and direct source IDs with optional names in resource details. SQL view writes allow time for server-side validation. Preview preserves literal column names such as `__proto__`, allows time for both server-side queries, and propagates HTTP 429 without replaying the request. The CLI shows full inferred column names even when the preview has no rows, displays exact decimals alongside other sample columns, and preserves the JSON response envelope.
- `test/unit/resources.test.ts` and `vega-command.test.ts` cover Resource `filterable` response validation and create/update round trips, preservation of explicit `false` and removal of server-managed vector dimensions in explicit Schema edits, and required boolean flags on submitted update Schemas. Metadata-only Table and Dataset updates omit the saved Schema and index configuration, including legacy Dataset names and stale Table index keys. Field-mapped LogicalView updates preserve complete read Schemas and reject incomplete older responses with an actionable `InputError` before PUT. Explicit complete Schemas remain usable over older read responses. Vega supplies the defaults.

- `test/unit/resources.test.ts` and `test/unit/vega-command.test.ts` cover the
  `logicalType` / `--logical-type` and
  `logicalViewDefinition` / `--logical-view-definition` renames: create and update
  send `logical_view_definition` and preserve existing definitions on unrelated updates.
  Creation sends `logical_type` and rejects a missing or null definition. Typed update tests check
  the exact request body for metadata edits to Tables, Datasets, composite views, and API Resources.
- API preview tests reject the legacy `validation` draft key before sending a request,
  including when the draft also supplies `api_validation`.

- Object metric response tests preserve `is_approximate` on the overall result; resource aggregation options expose `allowApproximate` and map it to the wire field `allow_approximate`. Resource tests cover omission, explicit true/false, alias preservation, and omission of aggregation options from cursor continuations.

- `test/unit/row-filter.test.ts` covers omitted user explanation flags, legacy
  explicit false, role-only semantics, invalid flag types, mapped policy sources,
  HTTP errors, and explanation after a mocked revision conflict through the public
  admin resource. `row-filter-command.test.ts` checks CLI JSON for a user response
  without the wire flag. Live permission and query-result consistency on 132
  remain separate acceptance checks.

- `model-sdk-completion.test.ts` and `model-command.test.ts` cover SDK/CLI metadata redaction and bigint preservation, shared LLM ID resolution, typed option forwarding, tool messages/chunks, SSE errors and premature EOF, callback failures, byte-split UTF-8/CRLF, empty data keep-alives, provider message extension preservation, cancellation, timeouts, and reader cleanup. `test/e2e/model-sdk.mjs` live-verified existing qwen3.8-max name/ID chat and stream, CLI options, small-model adapter masking, and tool-call parameters on 23; no tool was executed.

- `test/unit/metric-validation.test.ts` checks Object Metric V1 validation results, CLI JSON output and exit status, malformed responses, and HTTP errors. `test/e2e/metric-validation.mjs` is a read-only V1 validation probe for a configured metric; it requires a V1-capable deployment. `test/unit/object-metrics-v1.test.ts` checks V1 route and version pinning, typed recursive filters and result envelopes, current authoring routes, and published/trial participant drill-through. Python query tests verify that the compatibility keyword `analysis_dimensions` is serialized as the canonical `group_by` field and that current pagination and bucket-selection choices are forwarded. They also enforce the strict ontology-query body, route managed metric reads through Context Loader with branch and lifecycle context, normalize the managed response to the direct V1 envelope, and retain its receipt and parent operation. `test/unit/knowledge-networks.test.ts` checks SDK reads with omitted `data_properties`; the existing query and push-integrity regressions cover empty-schema behavior. `test/unit/vega.test.ts` checks the published index-capabilities API hint while retaining legacy empty-list normalization.
- `test/unit/object-metrics-v1.test.ts` also checks that CLI discovery warns about paginated metric IDs and forwards a non-main query branch; `python/tests/test_metrics_and_negation.py` rejects seconds passed as V1 time-window milliseconds before sending a request. Create-skill assets are guarded against retired metric request/result fields, and enterprise business-provenance tests keep live network and metric-definition resolution on the operation's recorded branch.
- `test/unit/trace-command.test.ts` runs the complete CLI tree and checks the
  outgoing query for conversation/interaction filters before and after the
  command. Ambient Trace context does not become an implicit search filter.
- `test/unit/http.test.ts` checks Authorization on the wire after refresh, request
  preservation, the one-refresh limit on failure, and BKN_TOKEN-origin 401 hints.
  Transient-failure retry is not implemented; it is designed in a separate change.
- `test/unit/build-wait.test.ts` uses fake time to check short wait deadlines and
  a task completing during the final poll interval, alongside task failure and
  unlimited-wait cases. Status requests still use the normal HTTP timeout.
- `test/unit/push-integrity.test.ts` checks CLI request order, branch-scoped
  snapshots, binding/operator loss warnings, unreadable reads, new networks,
  omitted `data_properties`, and 401/403 pre-push reads that warn and upload.
  Verified SDK calls use the same comparison. An isolated network was imported
  twice on the 14.103.77.23 test environment without false integrity warnings.
- `test/unit/push-integrity-dry-run.test.ts` checks that `bkn push --dry-run`
  previews the upload POST with redacted credentials and sends no read or write.
- `test/unit/bkn-validate.test.ts` checks file/line diagnostics for misaligned
  Markdown rows, escaped pipes, line continuations, first-table truncation,
  interrupted rows, and mixed logic-property formats, plus rejection before any
  upload. Three existing BKN directories were checked for new false positives.
- `test/unit/query-object-instance.test.ts` checks the real CLI and SDK wrapper
  reject unknown argument names, malformed nested conditions, extra filter or
  sort keys, combined `condition`/`filters`, cursor tokens without cursor mode,
  and mismatched `kn_id` before any request. The SDK and CLI omit the retired
  `search_after` field from outgoing queries. The tests also verify that a
  nonempty `properties` list triggers one schema GET and that missing or
  invisible fields stop the MCP query. `test/unit/auth-command.test.ts` checks
  that the env-shadow warning does not print URL credentials. The 401 hint in
  `test/unit/http.test.ts` also strips URL userinfo and query tokens before
  suggesting a new login.

- `test/unit/context-loader-contract.test.ts` and `python/tests/test_kn_rest.py`
  cover independent single-page subgraph requests, using the top-level offset for
  exploration and separate starting offsets for relation paths.
  They verify that subgraph JSON preserves `is_sorted: false` and source warnings,
  with independent sorting metadata for each relation path.
  `test/unit/query-object-instance-dry-run.test.ts` checks that the query preview
  sends nothing, including schema reads and MCP handshakes.

- `test/unit/resources.test.ts` verifies independent top-level exact statistics, valid zero counts, unknown collection times, and no fallback to legacy metadata statistics. Type assertions ensure resource summaries do not declare exact or estimated counts or count collection times.

- `knowledge-networks-contract.test.ts` and `bkn-command-flags.test.ts` verify
  `ignore_local_index` / `--ignore-local-index` forwarding. Python query tests
  verify the source bypass option and the actual `Page.query_source` response.

- Python traced-query tests verify opaque cursor continuation and multi-page
  iteration stay on MCP, preserve the interaction and row receipts, and send
  no REST requests.

- Python schema parsing regressions cover nullable schema lists and authenticated,
  branch-scoped object-detail hydration when list endpoints return summaries.
  Generator tests cover platform metric UUIDs starting with digits without changing
  wire IDs. Platform REST routing uses the configured unified gateway; sandbox
  deployment discovers it independently from the MCP endpoint.
- Multi-hop regression coverage verifies inherited row context, explicit context
  precedence and caller Authorization on the wire. Live capability acceptance
  distinguishes candidate source loaded for one verification call from the SDK
  actually pinned in the running sandbox image.
- `python/tests/test_kn_rest.py` checks that `execute_action` sends
  `object_input` for a create, one `relation_target` pair for a relation and
  no target for a tool, regenerated from the Context Loader contract in which an
  action no longer scans its condition for targets.

- `test/unit/vega.test.ts` and `vega-command.test.ts` verify SQL and DSL requests using only `query_format`, initial paging and opaque cursor continuation. SQL uses the shared MySQL SELECT subset; the resource Catalog selects its output dialect. The removed dialect CLI option is rejected before HTTP.

- `test/unit/vega.test.ts` and `vega-command.test.ts` verify that key-scoped builds preserve primary-key field names such as `__proto__` and exact integer values in SDK and CLI submissions and SDK task details.
  `test/unit/dry-run.test.ts` verifies the same fields and integer precision in the request preview, including credential redaction and zero network calls.

- `test/unit/vega.test.ts` checks Catalog deletion `will_delete` task-record totals,
  empty catalogs, and rejection of cancellation-only responses.

- `test/unit/vega.test.ts` checks that Connector Type list and detail responses
  preserve boolean `support_discover` values, normalize `null` and omitted values
  to `undefined`, and reject invalid types.

- `test/unit/vega-semantic.test.ts` and `vega-command.test.ts` cover explicit semantic output language forwarding and CLI validation. Live model output-language acceptance remains a separate environment check.
- The same semantic tests cover the saved-result apply request and public resource method, unchanged original dry-run mode, successful no-change responses with `applied=true`, conflict propagation without another task request, required CLI write modes, and rejection of threshold overrides. `vega-semantic-dry-run.test.ts` verifies request preview sends no business or version-preflight requests; `help-contract.test.ts` checks the apply WRITE section, task ID source, and review/apply guide, including that successful application ends the task's apply lifecycle even with no metadata changes and another strategy needs a new task. Backend schema/concurrency checks and a deployed end-to-end apply remain separate acceptance work.

- `test/unit/vega-discovery.test.ts` verifies typed resource-level exact count
  failures, historical results without failure details, rejection of malformed
  resource IDs, and forward-compatible failure codes.

- `test/unit/errors.test.ts` and `test/unit/context-loader.test.ts` verify shared
  error-code propagation through MCP, structured-code precedence and receipt
  retention, legacy lifecycle prefixes in JSON messages with safe user guidance,
  bounded array details, and tolerance of ignored legacy solution and link fields.

- `test/unit/errors.test.ts` pairs independent Trace HTTP envelopes with shared
  Error controls: eight bilingual reasons reach actual `formatError` output,
  while explicit blank/null shared descriptions keep the stable code fallback.
  Trace details and metadata handling remain independent of the reason field.

- `test/unit/evals.test.ts` covers the dedicated quality Eval resource, encoded
  network/run paths, monthly scheduling, optimistic revisions, 204 responses,
  integer precision, all five participant protocol calls, JSON and SSE replies
  with progress notifications, credential checks,
  UTF-8 payload budgets, malformed task responses, permission/conflict failures
  cancellation, rejected validation promises, and additive response fields. The backend independently checks all mounted Eval routes
  against OpenAPI. Live external-agent execution remains an integration check.

- `dry-run.test.ts` verifies that Eval participant `run_token` and `task_token`
  credentials are redacted inside the nested RPC body before request previews
  can be printed. Neither credential is sent during a dry run.

- `auth-store.test.ts` checks that native base64url platform keys read existing
  cache files and preserve the same directory mapping for all padding lengths
  and Unicode URLs, without regex-based encoding.

- Action contract regressions for Foundry #3059 verify operation metadata in
  schema writes, explicit relation/object targets, precise numeric identities,
  definition-only discovery, and operation filters before server pagination.
  The local branch passed lint, build, and 1458 unit tests (one optional live
  test skipped). The shared deployment returned 401 after its stored login
  expired; real new-model execution remains an integration acceptance item.

- `vega-api.test.ts` and `vega-api-command.test.ts` cover typed read-only API Resource creation/replacement, transient save-time validation, omitted/null/boolean variable sensitivity, unknown schema metadata, complete definition and exact-number round trips, explicit unpaged/single-page queries, Catalog precision opt-in/default-number compatibility and CLI mappings. SDK and CLI preview tests accept explicit `api_validation: null`. `resources.test.ts` verifies that API saves with upstream validation share the 150-second preview deadline, including raw definition and schema-only PUTs without `category`. Raw SQL view updates use the 90-second schema-probe deadline when `query_format` identifies the view, including payloads with a redundant `source_resource_id`. Derived view writes and API metadata-only edits keep the standard 30 seconds. `dry-run.test.ts` covers Resource sensitive-variable protection, credential query parameter values and defaults, and exact decimal/BIGINT previews. Default fractional-number results retain their existing behavior. Live API and knowledge-network acceptance remains separate.
- API Resource write tests cover forwarding literal response keys and reserved keys during creation, and preserving a saved API field alias when submitting the resource schema again.
- `vega-command.test.ts` checks that legacy index configuration flags still send an integer JSON token for integral values entered with a decimal point, on both creation and update.
- Resource SDK and CLI tests verify that SQL view writes preserve editable index features and the primary-key configuration. Preview-based updates preserve omitted features for matching fields and honor explicit replacement and clearing. Public view schemas accept the SDK's existing property feature type, and writes omit server-written vector dimensions.
- HTTP Catalog CLI regression tests cover lossless configuration updates using the saved connector type and integer serialization of connection options and login status codes.
- CLI dry-run tests cover exact bigint output without an HTTP request. Resource update tests cover fixed numeric fields in decimal or exponent notation and exact schema and logical-view definition round trips. Derived and composite detail tests cover native fractional values by default and exact fixed filters through opt-in reads, preview, and save.

- Object metric authoring schema fixtures, generated definition types, offline CLI discovery and version-aware request forwarding are covered by `test/unit/object-metric-authoring.test.ts`. The live service remains the authority for semantic validation and deployment permissions.
