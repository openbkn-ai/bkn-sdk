// Copyright (c) 2026 OpenBKN. All rights reserved.
// Licensed under the Apache License, Version 2.0. See the LICENSE file in the project root.

/** `openbkn bkn version …` and `openbkn bkn event …`. */
import type { Command } from "commander";
import { guide } from "../help/grouped-help.js";
import { flag, integer, leaf, pageFlags, required, revision } from "./_leaf.js";
import { nonNegativeInt, positiveInt, readBody } from "./_shared.js";

const versionNumber = positiveInt("version");
const retryKey = flag("--idempotency-key <key>", "retry key for this operation");
const notes = flag("--notes <text>", "notes recorded with the version and its event");
const background = flag(
  "--background",
  "answer {status: running} after five seconds; ask later with `operation` and the same --idempotency-key",
);
const bodyFlags = [
  flag("--body <json>", "request JSON"),
  flag("--body-file <path>", "read request JSON from a file"),
];

export function addVersionCommands(bkn: Command): void {
  const group = bkn
    .command("version")
    .description("Read, publish and manage knowledge-network versions (Professional)");
  leaf(group, "READ", "state <kn-id>", "Read versioning and draft revision", [], (kn, _o, knId) =>
    kn.versions(knId).state(),
  );
  leaf(
    group,
    "READ",
    "list <kn-id>",
    "List published versions",
    [
      flag("--status <list>", "running,history,deprecated,purged; default: all"),
      ...pageFlags(1000),
    ],
    (kn, o, knId) => kn.versions(knId).list({ status: o.status, offset: o.offset, limit: o.limit }),
  );
  leaf(group, "READ", "history <kn-id>", "Read version events", pageFlags(1000), (kn, o, knId) =>
    kn.versions(knId).history({ offset: o.offset, limit: o.limit }),
  );
  leaf(
    group,
    "READ",
    "get <kn-id> <kn-version>",
    "Read one published version",
    [],
    (kn, _o, knId, version) => kn.versions(knId).get(versionNumber(version)),
  );
  leaf(
    group,
    "READ",
    "referenced-resources <kn-id>",
    "List the resources, functions and skills that the draft and the versions use",
    [],
    (kn, _o, knId) => kn.versions(knId).referencedResources(),
  );
  leaf(
    group,
    "READ",
    "operation <kn-id> <idempotency-key>",
    "Ask how a background operation went",
    [],
    (kn, _o, knId, key) => kn.versions(knId).operation(key),
  );
  leaf(
    group,
    "RUN",
    "build-draft-index <kn-id>",
    "Bring the concept index of the draft up to date",
    [],
    (kn, _o, knId) => kn.versions(knId).buildDraftIndex(),
  );
  leaf(
    group,
    "WRITE",
    "enable <kn-id>",
    "Version the network from now on; its present definitions become the first version",
    [
      flag("--label <text>", "name of the first version, such as v1.0.0"),
      notes,
      retryKey,
      background,
    ],
    (kn, o, knId) =>
      kn.versions(knId).enable({ label: o.label, notes: o.notes }, o.idempotencyKey, {
        background: o.background,
      }),
  );
  leaf(
    group,
    "WRITE",
    "publish <kn-id>",
    "Publish the draft with expected running and draft revisions",
    [...bodyFlags, retryKey, background],
    (kn, o, knId) => {
      const api = kn.versions(knId);
      const body = readBody(o) as Parameters<typeof api.publish>[0];
      return api.publish(body, o.idempotencyKey, { background: o.background });
    },
  );
  leaf(
    group,
    "WRITE",
    "activate <kn-id> <kn-version>",
    "Make a published version the running one",
    [
      required(
        "--expected-running-version <n>",
        "the version you saw running; refused with 409 when it changed",
        revision("--expected-running-version"),
      ),
      notes,
      retryKey,
    ],
    (kn, o, knId, version) =>
      kn
        .versions(knId)
        .activate(
          versionNumber(version),
          { expected_running_version: o.expectedRunningVersion, notes: o.notes },
          o.idempotencyKey,
        ),
  );
  for (const [verb, summary] of [
    ["deprecate", "Mark a past version as deprecated (Enterprise)"],
    ["restore", "Bring a deprecated version back to the history (Enterprise)"],
    ["purge", "Delete the content of a version for good; its record stays (Enterprise)"],
  ] as const) {
    leaf(
      group,
      "WRITE",
      `${verb} <kn-id> <kn-version>`,
      summary,
      [notes, retryKey],
      (kn, o, knId, version) =>
        kn.versions(knId)[verb](versionNumber(version), { notes: o.notes }, o.idempotencyKey),
    );
  }
  leaf(
    group,
    "WRITE",
    "reset-draft <kn-id>",
    "Reset the draft using its expected revision",
    [...bodyFlags, retryKey],
    (kn, o, knId) => {
      const api = kn.versions(knId);
      return api.resetDraft(readBody(o) as Parameters<typeof api.resetDraft>[0], o.idempotencyKey);
    },
  );
  guide(
    group,
    `EDITING THE DRAFT OF A VERSIONED NETWORK
  Read with --kn-version draft; write with --branch draft. The running version stays as it is
  until publish. An update passes the definition's revision as --if-match; an import, or a
  delete of several definitions, passes the draft revision from \`state\` as
  --expected-draft-revision. The platform answers 428 when it is missing and 409 when it is
  stale. A write that does not name the draft is published at once and needs neither; the
  platform refuses it with 409 while the draft has unpublished changes.`,
  );
}

const filterFlags = [
  flag("--event-type <ids>", "only these event classes (comma-joined)"),
  flag("--object-key <key>", "only events about the object with this key"),
  flag("--from <ms>", "occurred at or after, epoch milliseconds", nonNegativeInt("--from")),
  flag("--to <ms>", "occurred before, epoch milliseconds", nonNegativeInt("--to")),
];
const filter = (o: Record<string, unknown>) => ({
  event_type: o.eventType as string | undefined,
  object_key: o.objectKey as string | undefined,
  from: o.from as number | undefined,
  to: o.to as number | undefined,
});

export function addEventCommands(bkn: Command): void {
  const group = bkn
    .command("event")
    .description("Events of a network: read, report, handle; rule checks (Professional)");
  leaf(
    group,
    "READ",
    "list <kn-id>",
    "List event instances",
    [
      ...filterFlags,
      flag("--status <list>", "unverified,verified,rejected,duplicate,closed; default: all"),
      flag("--cursor <cursor>", "continue a result page"),
      integer("--limit", "page size, at most 200"),
    ],
    (kn, o, knId) =>
      kn.events(knId).list({ ...filter(o), status: o.status, cursor: o.cursor, limit: o.limit }),
  );
  leaf(group, "READ", "get <kn-id> <event-id>", "Read one event instance", [], (kn, _o, knId, id) =>
    kn.events(knId).get(id),
  );
  leaf(
    group,
    "READ",
    "count <kn-id>",
    "Count events by event class; default: the last seven days",
    filterFlags,
    (kn, o, knId) => kn.events(knId).count(filter(o)),
  );
  leaf(
    group,
    "READ",
    "rule-checks <kn-id>",
    "List the last checks of rule event classes",
    [],
    (kn, _o, knId) => kn.events(knId).ruleChecks(),
  );
  leaf(
    group,
    "WRITE",
    "report <kn-id>",
    "Report an event of a class whose source is report",
    [
      flag("--body <json>", '{"event_type":"…", "title":"…", "object_key":"…", "detail":{…}}'),
      flag("--body-file <path>", "read the JSON body from a file"),
    ],
    (kn, o, knId) => {
      const api = kn.events(knId);
      return api.report(readBody(o) as Parameters<typeof api.report>[0]);
    },
  );
  leaf(
    group,
    "WRITE",
    "verify <kn-id> <event-id>",
    "Confirm that an event is real",
    [flag("--reason <text>", "why")],
    (kn, o, knId, id) => kn.events(knId).verify(id, o.reason),
  );
  for (const [action, summary] of [
    ["reject", "Mark an event as not real"],
    ["close", "Close an event that has been handled"],
    ["reopen", "Open a closed event again"],
  ] as const) {
    leaf(
      group,
      "WRITE",
      `${action} <kn-id> <event-id>`,
      summary,
      [required("--reason <text>", "why; kept with the event")],
      (kn, o, knId, id) => kn.events(knId).change(id, action, o.reason),
    );
  }
  leaf(
    group,
    "WRITE",
    "record-rule-check <kn-id>",
    "Record what an outside check of a rule event class found",
    [
      flag("--body <json>", '{"event_type":"…", "status":"ok", "hits":[{"key":"…"}]}'),
      flag("--body-file <path>", "read the JSON body from a file"),
    ],
    (kn, o, knId) => {
      const api = kn.events(knId);
      return api.recordRuleCheck(readBody(o) as Parameters<typeof api.recordRuleCheck>[0]);
    },
  );
}
