# @openbkn/bkn-sdk

🌐 **Website:** [openbkn.ai](https://openbkn.ai)

Unified TypeScript SDK + CLI for the **BKN** (Business Knowledge Network) platform.
One toolkit, two surfaces: the importable SDK and the `openbkn` CLI — both backed
by the same domain logic. A single unified CLI for the BKN platform, with the
operator surface nested under `openbkn admin`. Backend-only; no web UI.

> Status: every command/subcommand is implemented and self-consistent, with a
> full-depth grouped `--help` for every node. Reads + writes across all domains
> are validated against a live platform; a few paths are environment-gated on the
> test cluster (EACP `change-password`/`audit` upstream, physical-catalog
> `create-from-*`, populated trace index) — see
> `docs/exec-plans/tech-debt-tracker.md`.

## Install

```bash
npm install -g @openbkn/bkn-sdk   # CLI: `openbkn`
# or as a library
npm install @openbkn/bkn-sdk
```

Requires Node ≥ 22.19.0.

## Version compatibility

An SDK release works with the platform release of the same version. Before its first business
request, the SDK reads the platform's health endpoint and compares base versions, ignoring
prerelease and build suffixes: SDK `0.2.1` works with platform `0.2.1`, `0.2.1-rc.2` or
`0.2.1-<build>`, and not with `0.2.0` or `0.2.2`. Before 1.0, a patch release is not assumed to
be compatible with another; no wider range is promised.

1. **Find the platform version.** `openbkn platform info` prints it and works signed out and
   against a mismatched platform. It is also `ServerVersion` in
   `GET /api/bkn-backend/v1/health`.
2. **Install the SDK of that base version.** For a platform reporting `0.2.1-<build>`:
   `npm install -g @openbkn/bkn-sdk@0.2.1`. Each platform release has an SDK release of the same
   version on npm. The `latest` tag is the newest stable release, and `rc` is the release
   candidate for the next one, which matches a platform RC of the same base version.
3. **Log in again.** Signing in and the version check are separate steps: the credential is
   accepted first, then the platform version is checked, and on a mismatch the login fails with
   `Login was not saved` and nothing is stored.

A platform built from a development branch or modified source reports the version it is heading
toward, for which there may be no SDK release yet. That combination is not supported. Use the
SDK from the same source revision, or upgrade the platform to a release. If you have tested the
operations you rely on, `--skip-version-check` (CLI) or `BKN_SKIP_VERSION_CHECK=1` (CLI and
library) sends requests anyway, without any compatibility guarantee; the default check stays on.
Do not change the version a platform reports to get past the check.

## CLI

```bash
# Log in — attach a token, or OAuth (headless password / browser PKCE)
openbkn auth login https://your-platform --token "$TOKEN"
openbkn auth login https://your-platform -u <user> -p <password>   # headless OAuth
openbkn platform info                                                # platform version, edition, capabilities

# Knowledge networks
openbkn bkn list
openbkn bkn get <kn-id> --stats
openbkn bkn search <kn-id> "customer churn"
openbkn bkn object-type list <kn-id>

# Data platform
openbkn resource list --type table
openbkn vega catalog list
openbkn vega index-capabilities --json   # available fulltext analyzers and check time
openbkn model llm list

# Operator (nested)
openbkn admin org list
openbkn admin role list

# Raw passthrough to any endpoint
openbkn call /api/bkn-backend/v1/knowledge-networks --timeout 90
# One response per nonblank line, in order. Use a /api/ path and optional method and string data. A failed line does not stop later requests. Exit code 1 indicates failures.
echo '{"url":"/api/bkn-backend/v1/health"}' | openbkn call --batch

# Return an MCP tool result with its validated BKN Trace receipt
openbkn --json context tool-call <kn-id> <tool-name> --args '{"k":"v"}' --receipt

# Global flags: --base-url, --token, --user, --json/--compact, -k/--insecure,
#               --conversation-id/--interaction-id (BKN Trace correlation; also BKN_CONVERSATION_ID/BKN_INTERACTION_ID)
#               --new-conversation (ignore the remembered conversation for this command)
openbkn --help        # grouped command map
```

On a deploy with the managed lifecycle, commands continue the conversation the previous one
opened, so work spanning several commands lands in one thread. `openbkn context conversation` shows which
is in force and where it came from; `--forget` drops it. An explicit `--token` /
`BKN_TOKEN` opts out (identity there is the token, not the stored user) — use
`BKN_CONVERSATION_ID` to thread such a script's commands together.
`--interaction-id` / `BKN_INTERACTION_ID` can be supplied on its own for
existing scripts. The SDK follows the automatic lifecycle handshake, but does
not forward that orphan ID as a business header once it has opened an
authoritative context; it never invents a matching Conversation ID locally. Use
the returned receipt to establish the authoritative business context.

`context tool-call --receipt` requires `--json` or `--compact` and emits
`{ value, bkn_receipt }` (`--compact` is the one-line form). It is opt-in; the default command output and SDK
`context.toolCall()` remain business-value-only. The receipt is validated for this
call, not a bearer credential; confirm access under the current identity with
`openbkn trace receipts get <receipt-id>` when authorization evidence is required.
Check `bkn_receipt.receipt_status`, not whether `value` is `null`: a `pending`
receipt has no consumable value and must be read back by `receipt_id` rather
than retried. On a 0.1.5 platform a `completed` receipt carries only
`receipt_status`, `evidence_durability`, `observed_evidence_refs` and
`business_refs` (plus `partial_reasons` when set); `receipt_id` and the other
identity fields come with `pending` and terminal-replay receipts. To read the
complete record of a completed call, find its `receipt_id` with
`openbkn trace interactions operations <interaction-id>` and pass it to
`openbkn trace receipts get`.

Tokens are stored per platform/user under `~/.bkn/` (override: `BKN_CONFIG_DIR`).

Before configuring fulltext indexes, use `vega index-capabilities` to read the
deployment's supported analyzer IDs. This published Vega API changes no
configuration and starts no build. `openbkn bkn object-metric validate <kn-id> --body-file metric.json`
validates an unsaved Object Metric V1 definition. It prints
`{ valid, issues, output_shape }` and exits with code 1 when `valid` is false,
including when the server returns HTTP 200. `object-metric list` returns one page;
use `--offset`, `--limit`, and the response's `total_count` to find later metric IDs.

### Your Workshop apps in your own Agent (Enterprise)

One sentence to Claude Code, WorkBuddy or Codex is enough; the person signs in in the browser:

```bash
npx -y "@openbkn/bkn-sdk@0.3.1-0 - 0.3.1" app connect https://your-platform   # -k for a self-signed certificate
```

The range takes 0.3.1, or its newest release candidate until 0.3.1 is out; use your platform's
version in both places.

It writes one skill and one connection, both named `openbkn-my-work`, and no login. From the next
conversation on, a question about the apps' business finds its task and shows its card. `app list`
shows what is connected, running `app connect` again updates it, and `app disconnect` takes it out.
Only the person confirms a card: there is no command for it.

### Object Metric V1 authoring

Discover the public definition contract offline with
`openbkn bkn object-metric schema --json` and
`openbkn bkn object-metric example atomic --json`. The TypeScript SDK exports
`ObjectMetricDefinitionV1`, `getObjectMetricAuthoringSchema` and
`getObjectMetricExample`. The deployed registry and licence are checked separately
with `object-metric capabilities`. See the [authoring guide](schemas/object-metrics-v1/README.md).

## SDK

```ts
import { createClient } from "@openbkn/bkn-sdk";

const bkn = createClient({ baseUrl: "https://your-platform", token: process.env.BKN_TOKEN });

const networks = await bkn.kn.list({ limit: 10 });
const task = await bkn.vega.build({ resource_id: "r-1", mode: "batch" }, { wait: true });
const raw = await bkn.call("/api/...", { method: "GET" });
```

`bkn.kn.objectMetricValidate(knId, definition)` returns the exported
`ObjectMetricValidationResult` (`{ valid, issues, output_shape }`). A completed
negative validation is a result, while HTTP errors and malformed responses reject
the promise. Object-type reads may omit `data_properties` when none exist;
SDK reads preserve omission, and local validation and push-integrity checks accept it.

Object Metric V1 query, recursive filter, result, and drill-through contracts are
exported as TypeScript types. Runtime dimensions use `query.group_by`; choose its
property refs from the definition's `query_capabilities.analysis_dimensions`.

Importing the package has no side effects; `createClient` resolves config explicitly.

### In a browser

`@openbkn/bkn-sdk/browser` is the same client for a web page: one self-contained ES module with no Node built-ins and no `undici`. A page has no stored login and no environment, so the caller supplies both ends:

```ts
import { createClient } from "@openbkn/bkn-sdk/browser";

// baseUrl defaults to the page's origin; token may be a string or a function
// that returns the current one (synchronously), read at every request.
const bkn = createClient({ token: () => session.accessToken });
const networks = await bkn.kn.list({ limit: 10 });

// A page that must not see the token passes a fetch that forwards each request
// to whoever holds the session, and no token at all.
const framed = createClient({ baseUrl, fetch: forwardToHost });
```

The platform does not answer cross-origin requests, so the page must be served from the platform's own origin; a web app hosted elsewhere reaches the platform through its own backend. The version check applies as on Node. Methods that read or write local files (`kn.pull`, `skills.download`, …) throw here. There is no `insecure` option: certificate checks are the browser's.

### Platform version and edition

`openbkn platform info` (and `bkn.platform.info()`) says which platform you are talking to: its version, whether that matches this SDK, its edition, licence state and capabilities. It is not blocked by the version check, so it also works against a mismatched platform, and a part it cannot read (a refused token, an old platform, health unreachable) comes back `undefined` with a `versionError` / `editionError` reason instead of throwing. The CLI command also runs signed out, reporting the edition as unknown; `createClient` still needs a token.

```ts
const info = await bkn.platform.info();
info.platformVersion; info.compatible;       // from GET /api/bkn-backend/v1/health
info.edition; info.licensed; info.capabilities; // from GET /api/safe/v1/capabilities
```

Decide on `edition` and `capabilities` only; `features` is the licence's raw list, for display.

### Model invocation

LLM `chat` and `chatStream` accept a model name or numeric registry ID. Existing
calls remain valid; an optional last argument adds generation and transport controls.

```typescript
import { createClient, type ChatOptions } from "@openbkn/bkn-sdk";

const bkn = createClient();
const options: ChatOptions = { temperature: 0, maxTokens: 128, timeoutMs: 60_000 };
const messages = [{ role: "user", content: "Say hello briefly." }];
const reply = await bkn.models.llm.chat("model-name-or-id", messages, options);
const text = await bkn.models.llm.chatStream("model-name-or-id", messages,
  (delta) => process.stdout.write(delta), {
    ...options,
    onChunk: (chunk) => { /* tool-call deltas and usage are available here */ },
  });
```

Options use camelCase: `topP`, `topK`, `maxCompletionTokens`, `presencePenalty`,
`frequencyPenalty`, `responseFormat`, `tools`, `toolChoice`, `stop`, `cache`, and
`system` are also supported. Messages retain OpenAI `tool_calls` / `tool_call_id`
fields and accept structured or null content. Returned message extension fields
(e.g. `name`, `refusal`, `reasoning_content`) are preserved; roles are the backend
values `user`, `assistant`, `system`, and `tool`. Tools are described to the model,
never executed automatically. `signal` supports cancellation; inference defaults
to a 30-second timeout. Empty data keep-alives are ignored. Stream errors, malformed frames, or EOF before `[DONE]`
reject the promise; already emitted text is partial. `ModelStreamError.code`
preserves a provider error code when present. `onChunk` preserves structured
chunks while the return value remains concatenated text.

CLI: `openbkn model llm chat <name-or-id> -m "hello" --options
'{"temperature":0,"maxTokens":128,"timeoutMs":60000}'` (add `--stream` for text
streaming), or use `--options-file <path>`.

Model management list/get and small-model default reads mask `adapter_code` and
credential-shaped fields as `<redacted>` before returning to SDK or CLI callers.
These metadata results are not reusable edit payloads; provide configuration
credentials explicitly when changing a model. Raw `call` remains a passthrough.

### Account authentication for services

For a Node.js service that should establish its own account session instead of
reusing a prior CLI login, use the asynchronous authenticated factory. The SDK
keeps the OAuth session in memory and refreshes it automatically. It never
writes account credentials or tokens to `~/.bkn/`; use `onTokenRefresh` only
when the application intentionally persists refreshed credentials in its own
secret store.

```ts
import { createAuthenticatedClient } from "@openbkn/bkn-sdk";

const bkn = await createAuthenticatedClient({
  baseUrl: process.env.BKN_BASE_URL!,
  auth: {
    username: process.env.BKN_USERNAME!,
    password: process.env.BKN_PASSWORD!,
  },
});

const networks = await bkn.kn.list({ limit: 10 });
```

Before the first business request to a platform, the SDK checks that the platform's base version
matches its own; a mismatch stops the request with an error naming both versions and the SDK to
install. See [Version compatibility](#version-compatibility).

Dynamic-data responses (including Vega and ontology queries) may contain native
`bigint` values for integers outside JavaScript's safe range. Serialize such a result with the exported
`stringifyBigIntJSON()` helper instead of native `JSON.stringify()`.

### Sign users in to your app

An app that acts as its own users — a CLI, a desktop tool, a notebook, a web
service — signs them in with the `oauth` namespace and hands the tokens to
`createClient`, which then refreshes them the way a stored `openbkn auth login`
session is refreshed. Nothing is read from or written to `~/.bkn/`.

```ts
import { createClient, oauth } from "@openbkn/bkn-sdk";

const baseUrl = process.env.BKN_BASE_URL!;

// Once per app: register a public client (loopback callbacks on any port).
const { clientId } = await oauth.registerClient(baseUrl, { clientName: "My app" });

// Per user: listen on 127.0.0.1:8765, open the browser, take the callback.
const tokens = await oauth.login(baseUrl, { clientId });
await save(tokens); // keep the refresh token — see below

const bkn = createClient({
  baseUrl,
  tokens,
  clientId, // the refresh grant must name the client the tokens were issued to
  onTokenRefresh: save, // called with the full new set after every refresh
});
const networks = await bkn.kn.list({ limit: 10 });
```

`login` takes `{ clientId, redirectUri?, scope?, openBrowser?, onUrl?, timeoutMs?, insecure? }`.
It listens on the redirect's host and port (default `oauth.DEFAULT_REDIRECT_URI`,
`http://127.0.0.1:8765/callback`) before it opens the browser, passes the sign-in
URL to `onUrl` (default: print it on stderr) and waits up to five minutes. It
does not open a browser when `openBrowser` is `false` or the machine is headless.

**Web apps** receive the callback in their own handler:

```ts
// 1. Send the user to the platform; keep `req` in their session.
const req = oauth.authorizationRequest(baseUrl, { clientId, redirectUri: "https://app.example.com/cb" });
res.redirect(req.url); // req = { url, state, codeVerifier, clientId, redirectUri }

// 2. In the callback handler: checks `state`, then exchanges the code.
const tokens = await oauth.exchangeCode(baseUrl, req, { code, state });
```

**Headless machines** (no browser, or a client you cannot register) use the device
flow, which works with the built-in `openbkn-sdk` client:

```ts
const tokens = await oauth.deviceLogin(baseUrl, {
  onPrompt: (p) => console.log(`Open ${p.verificationUri} and enter ${p.userCode}`),
});
const bkn = createClient({ baseUrl, tokens, onTokenRefresh: save }); // clientId defaults to "openbkn-sdk"
```

`oauth.refresh(baseUrl, tokens, { clientId })` runs the refresh grant by hand. Sign-in
failures (denied, state mismatch, timeout, `invalid_grant`, no self-registration)
throw `InputError` with the platform's reason; tokens never appear in messages.
`registerClient` needs a platform with bkn-safe self-registration (releases after
0.2.0, unless an operator disabled it); elsewhere it throws and says to use
`deviceLogin` or ask an operator for a client.

Things to know:

1. **Save the refresh token from every callback.** Each refresh spends the old
   one; an app that keeps only the first must sign the user in again on its next
   start. `onTokenRefresh` receives the complete new set — store all of it. If it
   throws, the refresh counts as failed.
2. **Never refresh one user's token set from two processes.** The platform treats
   a reused refresh token as theft and revokes the whole chain, signing the user
   out everywhere. One process is safe (concurrent requests share one refresh);
   several instances need a shared store with a lock, or a single place that
   refreshes.
3. **A failed refresh means sign in again.** The token expired, was revoked, or the
   user disconnected the app under connected clients. The request then fails with
   the original 401 and a hint saying to sign the user in again.
4. **`login` serves loopback callbacks only** (CLIs, desktop apps, scripts,
   notebooks). A web app writes its own handler with `authorizationRequest` and
   `exchangeCode`, and an operator must allow its non-loopback callback origin.

### Quality evaluation (Professional and above)

`client.evals` is separate from Trace's `evalSetBuild` fixture utility. Management
calls use the closed `EVAL_OPERATIONS` catalogue and network-scoped permissions:

```ts
const evaluation = bkn.evals.forNetwork(knId);
const runs = await evaluation.request("searchEvalRuns", {
  query: { page: 1, limit: 30, status: "completed" },
});
```

The catalogue covers assets, rule application, daily/weekly/monthly
plans, frozen results, historical comparison and agent comparison. Management
business responses are `unknown`; validate the fields your application consumes.
See [Eval workflow](docs/product-specs/eval.md) for external participants. The five
participant methods never fetch gold or invoke a local autonomous runner.


### Network versions, events and documents (Professional and above)

Use `bkn.kn.versions(knId)` to read versioning state, publish or reset a draft.
Use `knVersion` to select a historical version or a draft when reading a schema.
`bkn.kn.draft(knId)` performs explicit draft writes and requires a definition
revision for replacement and removal. `bkn.kn.events(knId)` covers the event
ledger and rule checks. `bkn.kn.businessRules(knId)` and
`bkn.kn.businessTerms(knId)` build and maintain the business rules and the
glossary agents receive with the network. `bkn.kn.drafting(knId)` lets a model
propose rules, terms, metrics and handling inputs; it saves nothing.

For project construction on Professional and higher editions, use
`bkn.project.list()`, `bkn.project.create({ name })` or open an existing project
with `bkn.project.forProject(projectId)`:

```ts
const project = bkn.project.forProject(projectId);
const current = await project.get();
const delivery = await project.getDelivery();
console.log(current.round, current.draft_revision, delivery.can_publish);
```

For a file-only project, use `openbkn project create <name>` and
`openbkn project configure <project-id> --body-file config.json`. Configuration
replaces all sources and requirements. Supply a complete `{goal, config}` with
`config.files` containing each file's name, base ID, file ID and content version.
Read the current project with `openbkn project get <project-id> --json`. Use its
round and draft revision in a selection file, for example:

```json
{"round":1,"draft_revision":0,"file_refs":[{"base_id":5,"file_id":12,"content_version_id":"37"}]}
```

`openbkn project build <project-id> --body-file selection.json` starts a scoped
workflow for those files only. Use `extract` instead for concepts alone.
Check `progress`, `tasks` and `issues` before retrying a lost response. Inspect
`draft`, `records` and `links`, then run `validate` with the latest round and
revision. Use `delivery` to check results. See `openbkn project --help`.

On servers that support original text reads, use `openbkn project file-text <project-id>
--body-file file.json` with one pinned file reference, optionally including `block_ids`.
To continue a partial response, pass `next_offset` as `offset` with the same selection.
Use the execution ID from `workflow` for `stop` during file processing and the task ID
from `tasks` for `retry`.

The project resource covers configuration and source changes, workflow progress,
file extraction, candidate models, validation, publication and assistant
history. Use `startScopedWorkflow` for an explicit table/file selection and
`startWorkflow` for the standard workflow. Read progress via `listTasks`,
`getTaskProgress` and `getTask`; issue actions and retries are explicit.
Use `startAssistantExecution` to consume assistant SSE events and
`prepareAssistantPlan` / `executeAssistantPlan` to confirm an operation.
For revision-bound operations, use the latest project's `round` and
`draft_revision`. Validation results are advisory. Read delivery state and
review its warnings before calling `publish` with release notes. If the result
is pending, inspect delivery state before calling `retryPublication`.

`bkn.project.modelExtractions(projectId)` is deprecated and applies to the
legacy v0.2.x service. On construction deployments, use `extractFileConcepts`,
`buildFileModel` and `buildFileInstances` with the source's pinned content
version. Concept extraction returns an accepted workflow; read its progress and
file concepts after completion. Use `changeFilePurposes` with the explicitly
confirmed purpose and current project timestamp. `bkn.knowledgeBase` lists the datasets, documents, connections and
sources visible to the authenticated caller.

**0.3.0 preview migration.** Users of earlier 0.3.0 development builds must
handle the workflow returned by `extractFileConcepts`, use
`changeFilePurposes` in place of the retired `suggestFilePurposes`, and supply
`"concepts"` or `"instances"` for `file_extraction` when selecting an extraction
workflow. These construction methods were introduced after the 0.2.2 release.

Enterprise clients can use `bkn.workshop.listNetworkAnalyses(knId, { kind: ["graph"] })`
and `getAnalysis`, `createAnalysis`, `updateAnalysis`, `copyAnalysis` and other
analysis operations. Graph updates include the read revision and explicitly
preserve hidden nodes and aggregates when required by the platform.

Create a knowledge network with `mcpIgnoreLocalIndex: true` to select source
reads for exact MCP instance queries. The CLI accepts
`openbkn bkn create <name> --mcp-ignore-local-index true`.

## Develop

```bash
npm install
npm run lint     # biome + tsc --noEmit
npm test         # vitest (unit)
npm run build    # tsup → dist/ (library + `openbkn` bin)
```

## Help system

Every command, subcommand, and sub-subcommand ships a grouped `--help` that
lists its flags and arguments, so the tree is discoverable end to end.
`openbkn describe` prints the whole tree at once — sections, arguments, and
where each id comes from; `--json` ships the same thing as data.

## Agent skill

`skills/openbkn/` is an agent skill (for Claude Code / the [skills.sh](https://skills.sh)
ecosystem) that lets an AI drive the `openbkn` CLI from natural language. It
ships a `SKILL.md` (trigger intents, `allowed-tools: Bash(openbkn *)`, a
command-group map, examples, and cautions) plus per-domain cheat sheets under
`references/` (auth, appkey, notification, app, bkn, model, vega, resource, context, mcp,
skill, toolbox, function, osdk, trace, admin, call) and two how-tos
(build-a-KN, troubleshooting).

A second skill, `skills/create-bkn/`, guides an AI through **authoring** a BKN
definition tree (`network.bkn` + typed `value_types/` / `object_types/` /
`relation_types/` / `action_types/` / `concept_groups/` files, per the BKN 3.0
spec by default, or BKN 2.x) — with the format spec, templates, and a worked example under `references/`. It pairs with
the `openbkn` skill, which then runs `openbkn bkn validate` / `push` on the
tree it produced.

A third skill, `skills/create-skill/`, guides an AI through **authoring a Skill
package** for the execution factory — a `SKILL.md` that declares which metrics,
functions, actions and MCP tools of one knowledge network it uses and how an
agent should call them — and through writing a sandbox function with
`bkn-osdk` and registering it as a tool. Templates and a worked example that
was verified end-to-end live under `assets/` and `references/`.

None of the skills is part of the npm package — they're registered separately:

```bash
# Install a skill (globally), then ask in natural language:
npx skills add openbkn-ai/bkn-sdk@openbkn -g -y        # operate the platform
npx skills add openbkn-ai/bkn-sdk@create-bkn -g -y     # author .bkn files
npx skills add openbkn-ai/bkn-sdk@create-skill -g -y   # author a Skill package / function tool

#   "列出所有知识网络"  /  "list all knowledge networks"
#   "从 Vega catalog vcat-1 建一个名为 customers 的知识网络并构建索引"
#   "帮我建一个描述订单域的 BKN 知识网络文件"  /  "author a BKN network for the orders domain"
```

The `openbkn` skill assumes the `openbkn` CLI is installed (`npm i -g
@openbkn/bkn-sdk`) and you are logged in (`openbkn auth login`). It always defers
to live `openbkn <group> <sub> --help` for exact flags.

## License

BKN SDK is part of the OpenBKN project and is licensed under the
**Apache License, Version 2.0**. See [LICENSE](LICENSE) and [NOTICE](NOTICE).
