# Object Metric V1 authoring

The definition schema describes the complete canonical request for an atomic,
derived or composite metric. It is included in the npm package and has no
authentication or edition dependency. Function arity, property existence, type
compatibility, dependency status, authorization and other semantic rules are
validated by the deployed backend.

## Discover the contract

```sh
openbkn bkn object-metric schema --json
openbkn bkn object-metric example atomic --json > metric.json
openbkn bkn object-metric capabilities --json
```

The schema is [definition.schema.json](definition.schema.json) (JSON Schema
Draft 7). Complete examples are [atomic](atomic.json), [derived](derived.json)
and [composite](composite.json). Replace `orders` with the owning object type ID,
`status` with its actual property name, and each placeholder metric ID/version
with a published dependency. Read registry versions from capabilities
(`expression_language`, `function`, `aggregation`, `unit`) and copy them into
the corresponding lifecycle fields. The example uses ontology version
`current`, as in project-created definitions. Dependencies are created and
published in order: atomic, derived, composite.

## Validate, trial, and save

```sh
openbkn bkn object-metric validate <kn-id> --body-file metric.json
openbkn bkn object-metric preview <kn-id> --body-file metric.json
jq '{definition: ., query: {}}' metric.json > trial.json
openbkn bkn object-metric trial <kn-id> --body-file trial.json
openbkn bkn object-metric create <kn-id> --body-file metric.json
openbkn bkn object-metric validate-saved <kn-id> <metric-id> --metric-version 1
openbkn bkn object-metric publish <kn-id> <metric-id> --metric-version 1
openbkn bkn object-metric query <kn-id> <metric-id> --metric-version 1 --body '{}'
```

Check `valid` and trial result status before saving. The server assigns the
metric ID and initial version when creating a draft. Use the returned
definition ID and version. On versioned networks metric writes target the
network draft. The network draft must be published using the network
versioning API or Studio before the new metric is available at runtime.

Read a metric from a specific draft using
`get <kn-id> <metric-id> --kn-version draft --metric-version 1 --json`.
For an update, fetch its current `revision` and pass it as
`--if-match <revision>` along with the edited full definition. A stale
revision is a conflict. Draft deletion accepts either that revision or the
current `--expected-draft-revision`. Use `next-draft` to edit a published
metric. Read selectors use `--kn-version` independently of metric version.

## TypeScript SDK

```ts
import {
  createClient,
  getObjectMetricAuthoringSchema,
  getObjectMetricExample,
  type ObjectMetricDefinitionV1,
} from "@openbkn/bkn-sdk";

const schema = getObjectMetricAuthoringSchema();
const definition: ObjectMetricDefinitionV1 = getObjectMetricExample("atomic");
const client = createClient({ baseUrl: "https://your-platform", token: process.env.BKN_TOKEN });
definition.owner_object_type_id = "actual-object-type-id";
const capabilities = await client.kn.objectMetricCapabilities();
const validation = await client.kn.objectMetricValidate("kn-id", definition);
if (!validation.valid) throw new Error(JSON.stringify(validation.issues));
const result = await client.kn.objectMetricTrial("kn-id", { definition, query: {} });
```

For the actual authoring workflow, use the registry versions returned by
capabilities and review the trial data before creating or publishing. The
offline schema describes input shape; the validate and preview endpoints also
check ontology and semantic compatibility. The schema is freely available;
runtime authoring and queries require a Professional or higher platform and
appropriate permissions.

Maintainers can check the shipped examples against the EE backend strict decoder and definition validator with
`node scripts/check-object-metric-backend.mjs <openbkn-ee-checkout>`.
