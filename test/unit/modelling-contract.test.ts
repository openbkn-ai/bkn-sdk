// Copyright (c) 2026 OpenBKN. All rights reserved.
// Licensed under the Apache License, Version 2.0. See the LICENSE file in the project root.

/**
 * Every operation the platform documents for modelling a knowledge network — concept model,
 * dynamic model, business rules and terms — has a command here that sends it. The commands go
 * through the SDK, so one line covers both. When `scripts/capture-modelling-contract.mjs` finds a
 * new operation or parameter, a test below fails until it is covered or excluded with a reason.
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import pkg from "../../package.json" with { type: "json" };
import { buildProgram } from "../../src/cli-program.js";
import { packDirectoryToTar } from "../../src/utils/tar.js";
import snapshot from "../contracts/modelling-api.json" with { type: "json" };

const contract: Record<string, { parameters: string[] }> = snapshot.operations;

const NOT_MODELLING: Record<string, string> = {
  "GET /api/bkn-backend/v1/health": "service probe",
  "GET /api/ontology-query/v1/health": "service probe",
};
const NOT_SENT: Record<string, string> = {
  "query:validate_dependency": "deprecated name of strict_mode",
  "query:channel": "how the MCP service marks its own calls",
  "query:owner_id": "another name of box_id",
};
/** A search shares the document of the create on its route, whose modes it does not take. */
const OF_THE_CREATE = [
  "query:import_mode",
  "query:strict_mode",
  "query:confirm_clear_declarations",
];

const dir = mkdtempSync(join(tmpdir(), "bkn-modelling-"));
writeFileSync(
  join(dir, "network.bkn"),
  "---\ntype: knowledge_network\nid: kn\nname: Orders\n---\n",
);
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const LIST = "--name-pattern n --tag t --sort name --direction asc --offset 1 --limit 5";
const MODES = "--import-mode overwrite --confirm-clear-declarations --no-strict-mode";
const ENTRIES = `--body {"entries":[{"id":"x"}]}`;
const VERSION = "--kn-version draft --draft-revision 7";
const INSTANCES = "--branch b --exclude-system-properties _display --ignore-local-index";
const KN = "/api/bkn-backend/v1/knowledge-networks/{}";
const Q = "/api/ontology-query/v1/knowledge-networks/{}";
const DRAFT = "/api/bkn-agent/v1";

/** What object, relation and action types, and mostly risk types, have in common. */
const definitions = (kind: string, listFilters: string, searches = true) => ({
  [`GET ${KN}/${kind}s`]: [
    `${kind} list kn --branch b ${LIST} ${listFilters}`,
    `${kind} list kn ${VERSION}`,
  ],
  [`GET ${KN}/${kind}s/{}`]: [`${kind} get kn x --branch b`, `${kind} get kn x ${VERSION}`],
  [`POST ${KN}/${kind}s`]: `${kind} create kn --branch b ${ENTRIES} ${
    kind === "value-type" || kind === "risk-type" ? "--import-mode overwrite" : MODES
  }`,
  ...(searches
    ? { [`POST ${KN}/${kind}s [GET]`]: `${kind} search kn --branch b --body {"limit":5}` }
    : {}),
  [`PUT ${KN}/${kind}s/{}`]: `${kind} update kn x --branch draft --if-match 3 --body {} ${
    kind === "value-type" || kind === "risk-type" ? "" : "--no-strict-mode"
  }`,
  [`DELETE ${KN}/${kind}s/{}`]: `${kind} delete kn x --branch draft --if-match 3 --expected-draft-revision 7 ${
    kind === "object-type" ? "--force --delete-dataset --yes" : ""
  }`,
});

/** Operation → the arguments of `openbkn bkn` that send it; several when flags exclude each other. */
const COMMANDS: Record<string, string | string[]> = {
  // Networks
  "GET /api/bkn-backend/v1/knowledge-networks": `list ${LIST}`,
  [`GET ${KN}`]: ["get kn --branch b --stats --export --detail-level summary", `get kn ${VERSION}`],
  "POST /api/bkn-backend/v1/knowledge-networks": `create Orders --branch b --binding-policy detach ${MODES}`,
  [`PUT ${KN}`]: "update kn --branch b --no-strict-mode --body {}",
  [`DELETE ${KN}`]: "delete kn --branch b",
  "POST /api/bkn-backend/v1/knowledge-networks/names": "names kn,other",
  "GET /api/bkn-backend/v1/resources":
    "resources --keyword k --sort name --direction asc --offset 1 --limit 5",
  "GET /api/bkn-backend/v1/bkns/{}": `pull kn ${join(dir, "pulled")} --branch b --bkn-spec 3.0`,
  "POST /api/bkn-backend/v1/bkns": `push ${dir} --branch b --binding-policy detach --new-datasets --catalog-id c ${MODES}`,
  "GET /api/bkn-backend/v1/bkns/{}/check": "check kn --branch b",
  "POST /api/bkn-backend/v1/bkns/diff": "diff kn --base-version running --target-version draft",
  "POST /api/bkn-backend/v1/bkns/diff/object-data-stats": "diff-data kn other --object-type-id ot",
  [`POST ${KN}/validation`]: `validate-network kn --branch b --body {} ${MODES}`,
  [`GET ${KN}/overview-graph`]: [
    "overview-graph kn --branch b --node-limit 5 --edge-limit 5 --cursor c --concept-group-id cg",
    "overview-graph kn --focus-object-type-id ot --expand-depth 2",
  ],
  [`POST ${KN}/relation-type-paths`]: "relation-type-paths kn --branch b --body {}",
  [`POST ${KN}/cypher-queries`]: "cypher kn --branch b --query RETURN",
  [`POST ${Q}/subgraph`]: `subgraph kn ${INSTANCES} --query-type relation_path --include-logic-params --body {}`,
  [`POST ${Q}/subgraph/objects`]: `subgraph-objects kn ${INSTANCES} --include-logic-params --include-type-info ${ENTRIES}`,
  "GET /api/bkn-backend/v1/proxy-accounts": "proxy-account list",
  "POST /api/bkn-backend/v1/proxy-accounts/reconcile": "proxy-account reconcile",
  [`GET ${KN}/proxy-account`]: "proxy-account get kn",
  [`GET ${KN}/proxy-account/plan`]: "proxy-account plan kn",
  [`POST ${KN}/proxy-account/sync`]: "proxy-account sync kn",

  // Concept model
  ...definitions("object-type", "--kind event --exclude-kind event"),
  ...definitions(
    "relation-type",
    "--source-object-type-id a --target-object-type-id b --bound-object-type-id a,b",
  ),
  ...definitions("value-type", "--include-reference-count", false),
  ...definitions("risk-type", ""),
  [`GET ${KN}/value-types/{}/references`]: "value-type references kn x --branch b",
  ...Object.fromEntries(
    ["object-type", "relation-type", "action-type", "concept-group"].map((kind) => [
      `POST ${KN}/${kind}s/validation`,
      `${kind} validate kn --branch b ${ENTRIES} ${MODES}`,
    ]),
  ),
  [`GET ${KN}/object-types/{}/deletion-impact`]: [
    "object-type deletion-impact kn ot --branch b",
    "object-type deletion-impact kn ot --kn-version draft",
  ],
  "GET /api/bkn-backend/v1/data-resources/{}/usages": "data-usages r",
  [`GET ${KN}/object-types/{}/mapping-schema`]: "object-type mapping-schema kn ot --branch b",
  [`GET ${KN}/object-types/{}/sample-data`]:
    "object-type sample kn ot --branch b --limit 5 --offset 1 --need-total --search-after [1]",
  [`PUT ${KN}/object-types/{}/data_properties/{}`]: `object-type update-properties kn ot p1,p2 --branch b --no-strict-mode ${ENTRIES}`,
  [`GET ${Q}/object-types/{}/schema`]: "object-type published-schema kn ot --branch b",
  [`GET ${Q}/object-types/{}/sample-data`]:
    "object-type published-sample kn ot --branch b --limit 5 --offset 1 --need-total",
  [`POST ${Q}/object-types/{}`]: `object-type query kn ot ${INSTANCES} --include-logic-params --include-type-info --body {}`,
  [`POST ${Q}/object-types/{}/properties`]: `object-type properties kn ot ${INSTANCES} --include-type-info --body {}`,
  [`GET ${KN}/concept-groups`]: `concept-group list kn --branch b ${LIST}`,
  [`GET ${KN}/concept-groups/{}`]: "concept-group get kn cg --branch b --stats --mode m",
  [`POST ${KN}/concept-groups`]: `concept-group create kn --branch b --body {} ${MODES}`,
  [`PUT ${KN}/concept-groups/{}`]:
    "concept-group update kn cg --branch b --no-strict-mode --body {}",
  [`DELETE ${KN}/concept-groups/{}`]: "concept-group delete kn cg --branch b",
  [`POST ${KN}/concept-groups/{}/object-types`]: `concept-group add-members kn cg --branch b --no-strict-mode ${ENTRIES}`,
  [`DELETE ${KN}/concept-groups/{}/object-types/{}`]:
    "concept-group remove-members kn cg a,b --branch b",

  // Object metrics
  "GET /api/bkn-backend/v1/object-metrics/capabilities": "object-metric capabilities",
  [`GET ${KN}/object-metrics`]: [
    "object-metric list kn --branch b --keyword k --limit 5 --metric-type atomic --offset 1 --owner-object-type-id ot --status draft",
    `object-metric list kn ${VERSION}`,
  ],
  [`POST ${KN}/object-metrics`]: "object-metric create kn --branch b --body {}",
  [`GET ${KN}/object-metrics/{}`]: [
    "object-metric get kn m --branch b --metric-version 2",
    `object-metric get kn m ${VERSION}`,
  ],
  [`PUT ${KN}/object-metrics/{}`]:
    'object-metric update kn m --branch draft --metric-version 2 --if-match 3 --body {"version":2}',
  [`DELETE ${KN}/object-metrics/{}`]:
    "object-metric delete-draft kn m --branch draft --metric-version 2 --if-match 3 --expected-draft-revision 7",
  [`GET ${KN}/object-metrics/{}/deletion-check`]: [
    "object-metric deletion-check kn m --branch b --metric-version 2",
    `object-metric deletion-check kn m --metric-version 2 ${VERSION}`,
  ],
  [`GET ${KN}/object-metrics/{}/versions`]: [
    "object-metric versions kn m --branch b",
    `object-metric versions kn m ${VERSION}`,
  ],
  [`POST ${KN}/object-metrics/{}/versions`]: "object-metric next-draft kn m --branch b",
  [`POST ${KN}/object-metrics/preview`]: "object-metric preview kn --branch b --body {}",
  [`POST ${KN}/object-metrics/validate`]: "object-metric validate kn --branch b --body {}",
  [`POST ${KN}/object-metrics/{}/validate`]:
    "object-metric validate-saved kn m --branch b --metric-version 2",
  [`POST ${KN}/object-metrics/{}/publish`]:
    "object-metric publish kn m --branch b --metric-version 2",
  [`POST ${KN}/object-metrics/{}/deprecate`]:
    "object-metric deprecate kn m --branch b --metric-version 2",
  [`POST ${Q}/object-metrics/trial`]: "object-metric trial kn --branch b --body {}",
  [`POST ${Q}/object-metrics/trial/drill-through`]:
    "object-metric trial-drill-through kn --branch b --body {}",
  [`POST ${Q}/object-metrics/{}/data`]:
    "object-metric query kn m --branch b --metric-version 2 --body {}",
  [`POST ${Q}/object-metrics/{}/data/drill-through`]:
    "object-metric drill-through kn m --branch b --metric-version 2 --body {}",
  [`POST ${DRAFT}/metric-design/executions`]: "object-metric suggest kn --body {}",

  // Dynamic model: actions
  ...definitions(
    "action-type",
    "--action-type add --event-class e --exclude-operation-kind tool --operation-kind object --object-type-id ot --relation-operation create",
  ),
  [`POST ${Q}/action-types/{}`]: [
    "action-type query kn at --branch b --exclude-system-properties _display --include-type-info --body {}",
    `action-type query kn at ${VERSION} --body {}`,
  ],
  [`POST ${Q}/action-types/{}/execute`]: [
    "action-type execute kn at --branch b --body {}",
    `action-type execute kn at ${VERSION} --body {}`,
  ],
  [`POST ${Q}/action-trial`]: [
    "action-type trial kn --branch b --body {}",
    `action-type trial kn ${VERSION} --body {}`,
  ],
  [`GET ${Q}/action-types/{}/governance-digest`]: "action-type digest kn at",
  [`POST ${DRAFT}/handling-inputs/executions`]: "action-type suggest-inputs kn at --body {}",
  [`GET ${KN}/action-schedules`]:
    "action-schedule list kn --branch b --action-type-id at --name-pattern n --status active --sort name --direction asc --offset 1 --limit 5",
  [`GET ${KN}/action-schedules/{}`]: "action-schedule get kn s --branch b",
  [`POST ${KN}/action-schedules`]: "action-schedule create kn --branch b --body {}",
  [`PUT ${KN}/action-schedules/{}`]: "action-schedule update kn s --branch b --body {}",
  [`PUT ${KN}/action-schedules/{}/status`]: "action-schedule set-status kn s --branch b --body {}",
  [`POST ${KN}/action-schedules/{}/run`]: "action-schedule run kn s --branch b",
  [`DELETE ${KN}/action-schedules/{}`]: "action-schedule delete kn s --branch b",
  [`GET ${Q}/action-executions/{}`]: "action-execution kn e",
  [`POST ${Q}/action-executions/{}/index-sync/retry`]: "action-log retry-index-sync kn e",
  [`GET ${Q}/action-logs`]: [
    "action-log list kn --action-type-id at --from-conversation c --governance-request-id g --from-interaction i --keyword k --limit 5 --offset 1 --need-total --object-type-id ot --target-key 1 --status failed --trigger-type event --start-time-from 1 --start-time-to 2",
    "action-log list kn --search-after 1,x",
  ],
  [`GET ${Q}/action-logs/{}`]:
    "action-log get kn e --results-limit 5 --results-offset 1 --results-status failed",
  [`GET ${Q}/action-logs/{}/results`]:
    "action-log results kn e --limit 5 --offset 1 --status failed",
  [`POST ${Q}/action-logs/{}/cancel`]: "action-log cancel kn e",
  [`GET ${KN}/capabilities`]: [
    "capability list kn --branch b --box bx --metadata-type openapi --type function --mounted-only --with-detail --limit 5 --offset 1 --sort create_time --direction asc",
    `capability list kn ${VERSION}`,
  ],
  [`POST ${KN}/capabilities`]: "capability attach kn --branch b --skill s",
  [`DELETE ${KN}/capabilities/{}`]:
    "capability detach kn b1 --branch draft --if-match 3 --expected-draft-revision 7",

  // Dynamic model: events
  [`GET ${KN}/events`]:
    "event list kn --event-type e --status verified --object-key o --from 1 --to 2 --cursor c --limit 5",
  [`GET ${KN}/events/{}`]: "event get kn e",
  [`GET ${KN}/event-stats`]: "event count kn --event-type e --object-key o --from 1 --to 2",
  [`GET ${KN}/rule-checks`]: "event rule-checks kn",
  [`POST ${KN}/rule-checks`]: "event record-rule-check kn --body {}",
  [`POST ${KN}/events`]: "event report kn --body {}",
  [`POST ${KN}/events/{}/{}`]: [
    "event verify kn e",
    "event reject kn e --reason r",
    "event close kn e --reason r",
    "event reopen kn e --reason r",
  ],

  // Drafts and versions
  [`GET ${KN}/versioning`]: "version state kn",
  [`POST ${KN}/versioning`]: "version enable kn --background --idempotency-key k",
  [`GET ${KN}/versioning/operations/{}`]: "version operation kn k",
  [`GET ${KN}/versions`]: "version list kn --status running --limit 5 --offset 1",
  [`POST ${KN}/versions`]: "version publish kn --background --idempotency-key k --body {}",
  [`GET ${KN}/versions/events`]: "version history kn --limit 5 --offset 1",
  [`GET ${KN}/versions/referenced-resources`]: "version referenced-resources kn",
  [`GET ${KN}/versions/{}`]: "version get kn 2",
  [`POST ${KN}/versions/{}/activate`]:
    "version activate kn 2 --expected-running-version 1 --idempotency-key k",
  [`POST ${KN}/versions/{}/deprecate`]: "version deprecate kn 2 --idempotency-key k",
  [`POST ${KN}/versions/{}/restore`]: "version restore kn 2 --idempotency-key k",
  [`POST ${KN}/versions/{}/purge`]: "version purge kn 2 --idempotency-key k",
  [`POST ${KN}/draft/reset`]: "version reset-draft kn --idempotency-key k --body {}",
  [`POST ${KN}/draft/index`]: "version build-draft-index kn",

  // Business rules and terms
  [`GET ${KN}/business-rules`]:
    "business-rule list kn --keyword k --enabled true --object-type ot --action-type at --missing-link --offset 1 --limit 5",
  [`GET ${KN}/business-rules/{}`]: "business-rule get kn r",
  [`POST ${KN}/business-rules`]: "business-rule create kn --text t",
  [`PUT ${KN}/business-rules/{}`]: "business-rule update kn r --text t",
  [`DELETE ${KN}/business-rules/{}`]: "business-rule delete kn r",
  [`POST ${KN}/business-rules/{}/links`]: "business-rule link kn r --object-type ot",
  [`DELETE ${KN}/business-rules/{}/links/{}/{}`]: "business-rule unlink kn r --object-type ot",
  [`GET ${KN}/business-rules/{}/revisions`]: "business-rule revisions kn r",
  [`POST ${KN}/business-rules/{}/revisions/{}/restore`]: "business-rule restore kn r --revision 1",
  [`GET ${KN}/business-rules/{}/conversions`]: "business-rule conversions kn r",
  [`POST ${KN}/business-rules/{}/conversions`]:
    "business-rule record-conversion kn r --kind metric --target-id m",
  [`DELETE ${KN}/business-rules/{}/conversions/{}`]: "business-rule delete-conversion kn r c",
  [`GET ${KN}/business-knowledge/settings`]: "business-rule settings kn",
  [`PUT ${KN}/business-knowledge/settings`]: "business-rule set-review kn on",
  [`GET ${KN}/business-terms`]:
    "business-term list kn --category c --keyword k --status active --offset 1 --limit 5",
  [`POST ${KN}/business-terms`]: "business-term create kn --term t",
  [`PUT ${KN}/business-terms/{}`]: "business-term update kn x --definition d",
  [`DELETE ${KN}/business-terms/{}`]: "business-term delete kn x",
  [`GET ${KN}/business-terms/changes`]: "business-term changes kn --term x --offset 1 --limit 5",
  [`POST ${KN}/business-terms/lookup`]: "business-term lookup kn t",
  [`POST ${KN}/business-terms/status`]: "business-term confirm kn x",
  [`POST ${KN}/business-terms/import`]: `business-term import kn --body [{"term":"t"}]`,
  [`POST ${DRAFT}/business-knowledge/executions`]: [
    "business-rule suggest kn --text t",
    "business-rule extract kn --text t",
    "business-rule convert kn r",
    "business-term suggest kn t",
    "business-term extract kn --text t",
    "business-term define kn t",
  ],
};

type Sent = { method: string; path: string; parameters: Set<string>; override: string | null };

function platform(): Sent[] {
  const sent: Sent[] = [];
  const answer = (path: string) => {
    if (path.startsWith("/api/bkn-agent/")) {
      return new Response(
        'event: meta\ndata: {"run_id":"r"}\n\nevent: proposal\ndata: {"content":{}}\n\nevent: terminal\ndata: {"status":"succeeded"}\n\n',
        { headers: { "content-type": "text/event-stream" } },
      );
    }
    if (/\/bkns\/kn$/.test(path)) {
      return new Response(new Uint8Array(packDirectoryToTar(dir)));
    }
    return Response.json({
      valid: true,
      entries: [{ id: "x", term: "t", data_properties: [], data_source: null }],
      rows: [],
      total_count: 1,
      text: "t",
      revision: 2,
    });
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: URL | string, init: RequestInit = {}) => {
      const url = new URL(String(input));
      const headers = new Headers(init.headers);
      sent.push({
        method: init.method ?? "GET",
        path: url.pathname,
        parameters: new Set([
          ...[...url.searchParams.keys()].map((name) => `query:${name}`),
          ...[...headers.keys()].map((name) => `header:${name}`),
        ]),
        override: headers.get("x-http-method-override"),
      });
      return answer(url.pathname);
    }),
  );
  return sent;
}

async function run(command: string): Promise<void> {
  vi.spyOn(process.stdout, "write").mockImplementation(() => true);
  vi.spyOn(process.stderr, "write").mockImplementation(() => true);
  vi.stubEnv("BKN_SKIP_VERSION_CHECK", "1");
  const global = ["--base-url", "https://example.test", "--token", "t", "--json"];
  await buildProgram().parseAsync([...global, "bkn", ...command.split(" ").filter(Boolean)], {
    from: "user",
  });
}

afterEach(() => {
  process.exitCode = undefined;
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("the modelling API the platform documents", () => {
  it("was read again for this version of the package", () => {
    expect(
      snapshot.takenFor,
      "Run scripts/capture-modelling-contract.mjs on origin/main of bkn-foundry and openbkn-ee.",
    ).toBe(pkg.version);
  });

  it("has a command for every operation, or a reason not to", () => {
    const missing = Object.keys(contract).filter(
      (operation) => !(operation in COMMANDS) && !(operation in NOT_MODELLING),
    );
    expect(missing).toEqual([]);
  });

  it("documents every operation and parameter named here", () => {
    const named = [...Object.keys(COMMANDS), ...Object.keys(NOT_MODELLING)];
    expect(named.filter((operation) => !(operation in contract))).toEqual([]);
    const parameters = new Set(Object.values(contract).flatMap((o) => o.parameters));
    expect(Object.keys(NOT_SENT).filter((name) => !parameters.has(name))).toEqual([]);
  });

  it.each(Object.entries(COMMANDS))("%s", async (operation, commands) => {
    const [method = "", route = "", search] = operation.split(" ");
    const path = new RegExp(`^${route.replace(/\{\}/g, "[^/]+")}$`);
    const parameters = new Set<string>();
    for (const command of [commands].flat()) {
      const sent = platform();
      // An answer the client cannot use is fine here; the request is what counts.
      const failure = await run(command).catch(String);
      const matching = sent.filter(
        (request) =>
          request.method === method &&
          path.test(request.path) &&
          (search === undefined || request.override === "GET"),
      );
      expect(matching, `openbkn bkn ${command}\n${failure ?? ""}`).not.toHaveLength(0);
      for (const request of matching) {
        for (const name of request.parameters) parameters.add(name);
      }
    }
    const documented = contract[operation];
    const ignored = [...Object.keys(NOT_SENT), ...(search ? OF_THE_CREATE : [])];
    const unsent = documented?.parameters.filter(
      (name) => !ignored.includes(name) && !parameters.has(name),
    );
    expect(unsent).toEqual([]);
  });
});
