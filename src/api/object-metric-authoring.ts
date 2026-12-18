// Copyright (c) 2026 OpenBKN. All rights reserved.
// Licensed under the Apache License, Version 2.0. See the LICENSE file in the project root.

import atomic from "../../schemas/object-metrics-v1/atomic.json" with { type: "json" };
import composite from "../../schemas/object-metrics-v1/composite.json" with { type: "json" };
import schema from "../../schemas/object-metrics-v1/definition.schema.json" with { type: "json" };
import derived from "../../schemas/object-metrics-v1/derived.json" with { type: "json" };
import type { ObjectMetricDefinitionV1 } from "./object-metric-definition.js";

/** Draft saving may accept incomplete definitions; validate a complete definition before publishing. */
export type ObjectMetricDraftInput = Partial<ObjectMetricDefinitionV1>;

export type ObjectMetricKind = ObjectMetricDefinitionV1["metric_type"];

/** Offline, versioned request schema. The returned copy can be edited by callers. */
export function getObjectMetricAuthoringSchema(): Record<string, unknown> {
  return structuredClone(schema);
}

/** A complete example with placeholder ontology/dependency identifiers. */
export function getObjectMetricExample(kind: ObjectMetricKind): ObjectMetricDefinitionV1 {
  return structuredClone({ atomic, derived, composite }[kind]) as ObjectMetricDefinitionV1;
}
