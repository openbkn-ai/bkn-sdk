// Copyright (c) 2026 OpenBKN. All rights reserved.
// Licensed under the Apache License, Version 2.0. See the LICENSE file in the project root.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { load } from "js-yaml";
import { EVAL_OPERATIONS } from "../dist/index.js";

const root = process.argv[2];
assert(
  root,
  "Usage after npm run build: node scripts/check-ee-api-contract.mjs <openbkn-ee checkout>",
);
const methods = new Set(["get", "post", "put", "delete", "patch"]);
const routes = new Set();
for (const name of ["openapi.yaml", "openapi-management.yaml"]) {
  const spec = load(readFileSync(join(root, "eval/docs/openapi", name), "utf8"));
  for (const [path, item] of Object.entries(spec.paths)) {
    const marker = "/evals/";
    const offset = path.indexOf(marker);
    if (offset < 0) continue;
    for (const method of Object.keys(item)) {
      if (methods.has(method))
        routes.add(`${method.toUpperCase()} ${path.slice(offset + marker.length - 1)}`);
    }
  }
}
const sdk = new Set(Object.values(EVAL_OPERATIONS).map(({ method, path }) => `${method} ${path}`));
assert.deepEqual(
  [...sdk].sort(),
  [...routes].sort(),
  "Eval SDK operations differ from the EE OpenAPI contract",
);
console.log(`Verified ${sdk.size} Eval management operations against OpenBKN EE.`);
