// Copyright (c) 2026 OpenBKN. All rights reserved.
// Licensed under the Apache License, Version 2.0. See the LICENSE file in the project root.

/** `openbkn bkn …` — look at, check and compare whole networks. */
import type { Command } from "commander";
import { InputError } from "../utils/errors.js";
import {
  type Options,
  bodyFlags,
  branch,
  flag,
  importFlags,
  integer,
  leaf,
  readFlags,
  required,
  verdict,
  writeModes,
} from "./_leaf.js";
import { csv, readBody } from "./_shared.js";
import { entriesOf, instanceFlags, localIndexFlag, logicParamsFlag } from "./bkn-definitions.js";

const sideFlags = (["base", "target"] as const).flatMap((side) => [
  flag(`--${side}-version <version>`, `${side}: running, draft or a version number (Professional)`),
  flag(`--${side}-branch <b>`, `${side}: a branch; not with --${side}-version`),
]);

/** The two sides of a comparison; the target is the same network unless another is named. */
function sides(o: Options, baseId: string, targetId: string | undefined) {
  if (!targetId && ![o.baseVersion, o.baseBranch, o.targetVersion, o.targetBranch].some(Boolean)) {
    throw new InputError(
      "Name a second network, or two versions of this one: --base-version running --target-version draft.",
    );
  }
  return {
    base: { kn_id: baseId, branch: o.baseBranch, kn_version: o.baseVersion },
    target: { kn_id: targetId ?? baseId, branch: o.targetBranch, kn_version: o.targetVersion },
  };
}

export function addNetworkCommands(bkn: Command): void {
  leaf(
    bkn,
    "READ",
    "names <kn-ids>",
    "Read the names of networks by id (comma-joined); an unknown id is left out",
    [],
    (kn, _o, ids) => kn.names(csv(ids) ?? []),
  );
  leaf(
    bkn,
    "READ",
    "data-usages <resource-id>",
    "List the object and relation types that use a data resource; read it before deleting the resource",
    [],
    (kn, _o, resourceId) => kn.dataResourceUsages(resourceId),
  );
  leaf(
    bkn,
    "READ",
    "subgraph-objects <kn-id>",
    "Find the relations between the instances named in the body",
    [
      ...bodyFlags('[{"object_type_id":"…", "_instance_identity":{"<key>":…}}, …]'),
      ...instanceFlags,
      flag("--include-type-info", "include the object type definitions"),
      logicParamsFlag,
      localIndexFlag,
    ],
    (kn, o, knId) => kn.subgraphOfObjects(knId, entriesOf(readBody(o)) as never, o),
  );
  leaf(
    bkn,
    "READ",
    "overview-graph <kn-id>",
    "Read object types and relation types as a graph, page by page for a large network",
    [
      ...readFlags,
      integer("--node-limit", "object types per page, 1–500", 500),
      integer("--edge-limit", "relation types per page, 1–1000", 1000),
      flag("--cursor <cursor>", "next_cursor of the page before"),
      flag("--focus-object-type-id <id>", "only the neighbourhood of this object type"),
      integer("--expand-depth", "with --focus-object-type-id, how far: 1 or 2", 2),
      flag("--concept-group-id <id>", "only this concept group"),
    ],
    (kn, o, knId) => kn.overviewGraph(knId, o),
  );
  leaf(
    bkn,
    "READ",
    "check <kn-id>",
    "Report logic property parameters that execution drops and a BKN 3.0 package refuses",
    readFlags,
    (kn, o, knId) => kn.check(knId, o),
  );
  leaf(
    bkn,
    "RUN",
    "validate-network <kn-id>",
    "Check a whole network definition on the platform without saving; exits 1 when invalid",
    [
      ...bodyFlags("the body of a network create, with its object_types, relation_types, …"),
      branch,
      ...importFlags,
    ],
    (kn, o, knId) => verdict(kn.validateDefinitions(knId, "network", readBody(o), writeModes(o))),
  );
  leaf(
    bkn,
    "READ",
    "diff <kn-id> [target-kn-id]",
    "Compare two networks, or two versions of one, definition by definition",
    [
      ...sideFlags,
      flag("--fallback-by-name", "pair definitions that share no id by their name"),
      flag("--include-unchanged", "also list the identical definitions"),
    ],
    (kn, o, baseId, targetId) =>
      kn.diff({
        ...sides(o, baseId, targetId),
        fallback_by_name: o.fallbackByName,
        include_unchanged: o.includeUnchanged,
      }),
  );
  leaf(
    bkn,
    "READ",
    "diff-data <kn-id> [target-kn-id]",
    "Count rows and distinct keys behind one object type on each side; reads the source data",
    [
      required("--object-type-id <id>", "the object type"),
      flag("--target-object-type-id <id>", "its id on the target side (default: the same)"),
      ...sideFlags,
    ],
    (kn, o, baseId, targetId) => {
      const { base, target } = sides(o, baseId, targetId);
      return kn.diffObjectData({
        base: { ...base, ot_id: o.objectTypeId },
        target: { ...target, ot_id: o.targetObjectTypeId ?? o.objectTypeId },
      });
    },
  );
}
