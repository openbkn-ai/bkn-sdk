---
name: create-bkn
description: >-
  Guides creation of BKN (Business Knowledge Network) definition files in either spec version:
  BKN 3.0 (default) or BKN 2.x.
  Covers network, value_type, object_type, relation_type, action_type, concept_group, including
  property declarations (semantic, required, constraints), value types and enums, aliases, relation
  declarations (reverse name, cardinality, constraints, relation properties), lifecycle and
  fallback paths. Use when creating knowledge networks, BKN files, object types, relation types,
  action types, value types, concept groups, or when user asks to model business knowledge in BKN format,
  or wants the platform to keep business records (customers, visits, orders) that no table holds yet.
  When the openbkn skill is also loaded, use it to run the openbkn CLI (auth, bkn push) after files exist.
---

# Create BKN

Generate well-formed BKN directories (Markdown + YAML frontmatter) in either spec version: BKN 3.0 (default) or BKN 2.x.

## Works with the openbkn skill

**create-bkn** authors the `.bkn` tree; the **openbkn** skill runs `openbkn auth login` and `openbkn bkn push` / `pull` after files exist.

## What is BKN

BKN is Markdown + YAML frontmatter for schema; one file per definition under typed subfolders. Details (sections, required tables, types, every declaration) live in [references/SPECIFICATION.llm.md](references/SPECIFICATION.llm.md).

## Spec version: 3.0 or 2.x

Pick the spec version before writing anything:

| Write | When | `network.bkn` | Example |
|-------|------|---------------|---------|
| **BKN 3.0** (default) | Target platform 0.2.2 or later; 0.2.1 too, without `### Operation Config` (see below) | `bkn_spec: "3.0"` | [references/examples/clinic-lab/](references/examples/clinic-lab/) |
| **BKN 2.x** | The user asks for 2.x, or the target platform only reads 2.x (0.2.0) | no `bkn_spec` | [references/examples/clinic-lab-2.x/](references/examples/clinic-lab-2.x/) |

- Find the target platform with `openbkn --version`: the CLI only talks to a platform of its own version. If the user names a version, use that; if neither the spec nor the platform is known, ask.
- A 2.x package is the 3.0 writing minus the 3.0 additions (value types, declarations, aliases, lifecycle, fallback paths); what they would say goes into descriptions. Every platform reads it the same way, including 0.2.1 and later. The rules are in [references/SPECIFICATION.llm.md](references/SPECIFICATION.llm.md#2x-规范写法).
- Never mix the two: 2.x readers (no `bkn_spec`, or a 0.2.0 platform) import 3.0 content without an error, but `### Property Constraints` and `### Relation Constraints` become description text, value types and aliases are dropped, and fallback paths and deprecated relations become ordinary relations.
- 3.0 accepts **one way to write each thing**. Unknown frontmatter fields, unknown `###` sections, unknown or legacy columns and wrappers are rejected on push with the file and position. Write only what the spec lists.
- The templates are 3.0; for 2.x drop the 3.0 parts the spec lists.
- The templates and examples write `### Operation Config` on every action, which 0.2.2 requires. A 0.2.1 platform rejects the section in a 3.0 package as unknown, so for 0.2.1 leave it out of every action type.

## From tables to object types

A table is how the data is stored; an object type is a thing or an event the business talks about. One wide table often holds several. Decide the object types before writing them, in this order:

1. **One object type per kind of row.** For every table, say what one row stands for and bind that object type to the table. The key answers it, not the table name or the last column: rows told apart by ward round and line number are lines of a ward round, also in a table called "drugs". Leave no table in scope out on your own: model one that only serves a report too, and say so in its description.
2. **Column names that are values.** When headers are years, months, wards or other values of one dimension, turn those columns into rows with a view: one row per original row and header, with the header as a property and part of the key. Otherwise a new year needs a new property and nobody can ask for a trend. A table on its side (one column per instance, attributes in rows) is turned the other way: one row per instance, one column per attribute.
3. **Look for other things inside the rows.** Candidate: a column, or a few columns together, whose values repeat across rows and fix the values of other columns (the same patient number always comes with the same name and birth date). Check it on the data, not on the column names: the number of distinct keys equals the number of distinct key-plus-attribute rows. An attribute that differs for a few keys stays with the row. The key must be complete: if it is not unique after removing duplicates, add a column to it or drop the candidate.
4. **Keep the candidates that mean something.** Give it an object type of its own when people would ask about it by itself or when several tables refer to it. Leave it as properties when it is a code and its label (→ enum value type), a part of a date, or a grouping nobody asks about.
5. **One thing, one object type.** When the thing already has a table with one row each, use that table and only add the relation. When it appears inside several tables, still write one object type. Two tables with one row each for the same things (the same key values, one with the patient's name, one with the insurer) are one object type, bound to a view that joins them on the key; two object types with the same key are nearly always this case. Keep them apart when their rows record different things that share a key (a ward's temperature and its cleaning on the same day), or when the key is a running number that matches by chance.
6. **Bind it to a view with one row per key**, never to the wide table itself, where the same instance would show up once per row. When several tables supply the thing, the view combines them. Its primary key is the key found in step 3.
7. **Connect and keep.** Add a `many_to_one` relation from the row's object type to the new one on the key. Every column that points to another object type gets its own relation, also when two point to the same one (ordered on, delivered on). The row's object type keeps its properties, and a property that appears in both uses the same value type, unit and description.
8. **Mark what happened.** Put every object type whose rows each record something that happened or was measured (an order, a payment, a reading, a yearly count) in one concept group with the id `event` and the name "Business events" (业务事件). People, places, products, calendars and code tables stay out. The rows need no date column: a year, a text or a relation to a calendar also tells when. `Semantic: event_time` is a separate declaration and fits only `date`, `datetime` and `timestamp` properties; the event class (`kinds: [event]`) is an entry of the platform's event ledger, not this.

Tables that are already normalized have nothing to split: one table, one object type is then the right answer. Do not split to reach a number, and do not merge tables whose rows stand for different things.

On a platform, create the view first and bind the object type to its resource ID. This needs the Professional edition; without it, leave the attributes in the row's object type and say so in its description, and connect two tables with the same key by a `one_to_one` relation. The query of a view reads tables, written as `{{<resource-id>}}`, with `WHERE`, `JOIN` / `LEFT JOIN … ON`, `UNION` and `UNION ALL`. `DISTINCT`, `GROUP BY`, aggregates, subqueries, `FULL JOIN`, `USING` and other views are refused:

```sql
-- one row per key: the same SELECT twice, UNION removes the duplicates
SELECT patient_no, patient_name FROM {{<resource-id>}} WHERE patient_no IS NOT NULL
UNION SELECT patient_no, patient_name FROM {{<resource-id>}} WHERE patient_no IS NOT NULL
-- columns into rows: one branch per header, every computed column with its alias in every branch
SELECT ward, 2024 AS year, beds_2024 AS beds FROM {{<resource-id>}}
UNION ALL SELECT ward, 2025 AS year, beds_2025 AS beds FROM {{<resource-id>}}
-- two tables with one row per patient: start from the one that holds every key; if neither does, use a one_to_one relation
SELECT a.patient_no, a.patient_name, b.insurer FROM {{<resource-id-a>}} a LEFT JOIN {{<resource-id-b>}} b ON a.patient_no = b.patient_no
```

- Keep the column names of the source, so that a property can be traced back. Only letters, digits and `_` are allowed: give other names an alias (`"Patient Name" AS Patient_Name`); readable names belong to the properties.
- Quote names the way the source database does: backticks in MySQL and MariaDB, where `"2024"` in double quotes is a text, not a column.
- Turning a table that lies on its side needs one self-join per attribute; with more than a few, turn it before loading it.

```bash
openbkn vega resource preview --json -d '{"catalog_id":"<catalog-id>","name":"v_patient","category":"logical_view","enabled":true,"logical_type":"query","logical_view_definition":{"query_format":"sql","query":"<query>"}}'
openbkn vega resource create --json --catalog-id <catalog-id> --name v_patient --category logical_view --logical-type query \
  --logical-view-definition '<logical_view_definition of the draft>' --schema-definition '<schema_definition from the preview>'
```

## Things without a table

When the user describes what they want to keep (customers, visits, purchase orders) and no table holds it, the platform creates the storage: `openbkn bkn push <dir> --new-datasets` makes one Dataset per object type, with a field for each data property, and binds it. The user never creates a table, looks up an ID or maps a field.

Use `--new-datasets` only when the user wants the records kept on the platform. When they only want the model, or the data will come from another system later, push without it: the object types then have no data, which is fine. If it is not clear, ask where the records are to be kept. The option covers every object type in the package that has no data and cannot leave one out: when some are only modelled, say so in step 3, because they get an empty Dataset too.

1. **Ask only about the business**: what one record is, what tells two records apart, what is kept about it, which values a status can take. Decide IDs, types, keys, catalogs and file names yourself, and state an assumption instead of asking when the answer is likely.
2. **Write the object type without `### Data Source` and without the `Mapped Field` column.** The rest is as usual, with these limits, because every data property becomes a field:
   - `Primary Keys` is required. When nothing in the business tells records apart, add a number such as `visit_no`.
   - Property names start with a letter and hold only letters, digits and `_`. The business name goes into `Display Name`.
   - Use `string` where the templates write `keyword`, also as the `base_type` of a value type the property references. `binary` and `vector` cannot be stored.
3. **Show the model once, in plain words**: the things, what is kept about each, what tells records apart, how they are connected. No IDs, types or file names. After the user agrees, validate and push without further questions.
4. **Enter the first records** when the user has some. Show them and get a yes, then write each to its Dataset (the `id` in the push answer's `datasets`), with property names as keys. The record's key is its document ID, so that writing it again changes the record and does not add a second one; for a key with characters other than letters, digits, `-` and `_`, use its SHA-256.

```bash
openbkn bkn push <dir> --new-datasets
openbkn vega resource document-upsert <dataset-id> V-001 --data '{"visit_no":"V-001","customer_no":"C-01","visited_on":"2026-01-15"}'
openbkn bkn cypher <kn-id> --query 'MATCH (v:visit) RETURN v.visit_no, v.visited_on LIMIT 10'
```

Object types with a table and without one can be in the same package: the first keep their `### Data Source`, the others get a Dataset. Event classes (`kinds: [event]`) are left out, because the platform keeps their data.

## Directory layout

Do not hand-write a `CHECKSUM`, and delete it when you copy the example and change its files: a stale one only makes push warn, but a package with object metrics is refused. `openbkn bkn pull` writes a fresh one.

```
{network_dir}/
├── SKILL.md
├── network.bkn
├── CHECKSUM                 # optional; generated on export — do not write or copy one
├── value_types/             # 3.0 only: enums, formats, ranges reused by properties
├── object_types/
├── relation_types/
├── action_types/
├── risk_types/
└── concept_groups/
```

## Workflow

1. **Spec version** — 3.0 or 2.x (see [Spec version](#spec-version-30-or-2x))
2. **Gather requirements** — objects (see [From tables to object types](#from-tables-to-object-types)) and their key properties, relations (and which ones are reliable), actions, code tables / dictionaries, optional concept groups
3. **Read spec** — [references/SPECIFICATION.llm.md](references/SPECIFICATION.llm.md) (format rules, sections, declarations)
4. **Pick templates** — copy/adapt from [assets/templates/](assets/templates/)
5. **Create `network.bkn`** — root file; `bkn_spec: "3.0"` for 3.0, none for 2.x; title and network description only
6. **Create `value_types/*.bkn`** (3.0 only) — one per code table (enum), fixed format (pattern / length) or bounded number (range / unit) that properties share
7. **Create `object_types/*.bkn`** — one file per object, `{id}.bkn`; for 3.0 declare semantic, required, aliases and constraints
8. **Create `relation_types/*.bkn`** — one file per relation; for 3.0 declare reverse name, cardinality, constraints; mark helper relations `secondary` and link fallback paths with `fallback_for`
9. **Create `action_types/*.bkn`** (Professional edition only, from 0.2.2; skip on Community) — one file per action, one tool per action; `### Operation Config` says whether it acts on an object (`object`), links or unlinks two objects (`relation`) or just calls a tool (`tool`)
10. **Create `concept_groups/*.bkn`** — `event` for what happened (see [From tables to object types](#from-tables-to-object-types), step 8); others optional
11. **Add root `SKILL.md` in the BKN directory** — same folder as `network.bkn` (this is **not** the create-bkn skill file); agent-facing guide for that network (see [Delivered BKN: root SKILL.md](#delivered-bkn-root-skillmd))
12. **Review (MUST)** — cross-check [Validation checklist](#validation-checklist) and [Business rules placement](#business-rules-placement); fix IDs, cross-refs, headings
13. **Validate (MUST)** — `openbkn bkn validate <dir>` (see [Validation](#validation))
14. **Import** (optional) — `openbkn bkn push <dir>`, with `--new-datasets` when the user wants records kept on the platform (see [Things without a table](#things-without-a-table))

## Import (openbkn CLI)

Requires the `openbkn` CLI from `@openbkn/bkn-sdk` (`npm install -g @openbkn/bkn-sdk`; Node.js 22.19.0+). `push` uses `tar`; on macOS `COPYFILE_DISABLE=1` is set by the tool.

- **Platform auth** — Don't pre-check with `openbkn auth status`; run `openbkn bkn push` directly (`validate` is offline and needs no login). Only when it fails with 401 / not authorized, run `openbkn auth login <platform-url>` and retry.
- **BKN validation** — If workflow step 13 (`openbkn bkn validate <dir>`) **already succeeded** for this directory, **do not** repeat validate before `push` unless you changed `.bkn` files. If you have **not** validated yet, run `validate` before `push`.
- **3.0 rules** — a 0.2.1+ platform checks the 3.0 rules on push and names the file, section and field of each problem. Fix the file and push again. A 2.x package is read with the 2.x rules on every platform.
- **Professional edition** — from 0.2.2 action types, event classes and capability mounts (`capabilities:`) are Professional features. A Community platform does not include them; `openbkn` commands that touch them then say the feature requires Professional.
- **Logic properties** — a logic property is one read-only Cypher statement (`Type` and `Source Type` = `cypher`, a `**Statement**` label and one fenced `cypher` block that starts from the current instance by primary key and returns one scalar column, at most one row). The `tool` source is retired in every edition.
- **Object Metric V1 (Professional)** — discover the public definition with `openbkn bkn object-metric schema --json` and `example atomic --json` (or `derived` / `composite`). For a published aggregate across object instances, create a separate draft with `openbkn bkn object-metric create <kn-id> --body-file <definition.json>` or SDK `kn.objectMetricCreate`. Run `validate-saved` and `publish` with the same `--metric-version`. For a calculation on one object instance, use a Cypher logic property. Define few metrics: one for each number the business follows (revenue, number of orders, conversion rate), not a sum or average for every numeric column, and no copies per dimension, period or filter, which are chosen in the query.
- **Tools** — every toolbox or MCP tool an action references must exist on the target platform, or push fails listing the missing tools. To import the model without them, push with `--binding-policy detach` and bind the tools on the platform afterwards.
- **Pushing again** — an object type written without `### Data Source` keeps the data it is bound to. `--binding-policy detach` clears the binding, and so does `--import-mode replace` without `--new-datasets`: the records stay, but no object type shows them.
- **New Datasets** — `--new-datasets` checks all object types before it creates anything and lists every problem at once: correct the files and push again. When the push fails, the network is not saved and the new Datasets are removed. Three answers need more than a correction:
  - A Dataset of that name exists already, often because the network was deleted and its data was kept. Ask the user whether to go on with the old records or to start empty. Old records: put the Dataset's ID (`openbkn vega resource list --name <name> --type dataset`) into `### Data Source` and fill in `Mapped Field`. Start empty: name the new Dataset in a `### Data Source` row with an empty `ID`.
  - 403 for creating a data catalog: ask an administrator for the permission, or pass `--catalog-id` with a catalog the user may manage. Do not pick one from the catalog list yourself: some are the platform's own.
  - 409 "proxy synchronization must finish": the push before is still being applied. Wait a few seconds and push again.

```bash
openbkn bkn push <dir> [--branch main] [--new-datasets] [--binding-policy detach]
```

Export: `openbkn bkn pull <kn-id> [<dir>]`. More subcommands: `openbkn bkn --help` (see the openbkn skill if loaded).

## Validation

`openbkn bkn validate <dir>` — must pass before delivery or upload. It is an offline check: it loads `network.bkn` and sibling `.bkn` files, checks frontmatter, IDs, table shape, relation endpoints, unsupported `metric` logic properties and each action's `Operation Config` (a missing one only warns, for platforms 0.2.1 and earlier), and prints counts (object types, relation types, concept groups, value types). The platform checks the full 3.0 rules on push.

A `capabilities:` section in `network.bkn` never fails validation. Read `capabilities.skipped` and the warnings instead: an entry listed there binds on no platform. After `push`, the answer's `capabilities.skipped` names what this platform could not resolve.

## Per-type reference

| Kind | Template | Example (clinic-lab, 3.0) |
|------|----------|----------------------|
| Network | [network_type.bkn.template](assets/templates/network_type.bkn.template) | [network.bkn](references/examples/clinic-lab/network.bkn) |
| Value type | [value_type.bkn.template](assets/templates/value_type.bkn.template) | [lis_apply_status.bkn](references/examples/clinic-lab/value_types/lis_apply_status.bkn) (enum), [cn_id_card.bkn](references/examples/clinic-lab/value_types/cn_id_card.bkn) (format), [amount_cny.bkn](references/examples/clinic-lab/value_types/amount_cny.bkn) (range) |
| Object | [object_type.bkn.template](assets/templates/object_type.bkn.template) | [lab_order.bkn](references/examples/clinic-lab/object_types/lab_order.bkn), [patient.bkn](references/examples/clinic-lab/object_types/patient.bkn) |
| Relation (direct) | [relation_type.bkn.template](assets/templates/relation_type.bkn.template) | [order_for_patient.bkn](references/examples/clinic-lab/relation_types/order_for_patient.bkn), [department_under.bkn](references/examples/clinic-lab/relation_types/department_under.bkn) (self, transitive) |
| Relation (indirect, with properties) | [relation_type_indirect.bkn.template](assets/templates/relation_type_indirect.bkn.template) | [doctor_in_department.bkn](references/examples/clinic-lab/relation_types/doctor_in_department.bkn) |
| Fallback path / lifecycle | — | [order_for_patient_by_id_card.bkn](references/examples/clinic-lab/relation_types/order_for_patient_by_id_card.bkn), [order_by_legacy_doctor.bkn](references/examples/clinic-lab/relation_types/order_by_legacy_doctor.bkn) |
| Action | [action_type.bkn.template](assets/templates/action_type.bkn.template) | [revoke_lab_order.bkn](references/examples/clinic-lab/action_types/revoke_lab_order.bkn) |
| Concept group | [concept_group.bkn.template](assets/templates/concept_group.bkn.template) | [lab.bkn](references/examples/clinic-lab/concept_groups/lab.bkn) |

Templates are complete 3.0 files: replace every `{placeholder}`, and delete rows, columns, keys or sections you do not need (a column no property uses, such as `Semantic` or `Aliases`, is left out whole). Full rules and optional sections: [references/SPECIFICATION.llm.md](references/SPECIFICATION.llm.md).

## Declarations: when to use what

- **Code table / dictionary** (status codes, department codes) → enum value type, referenced with `value_type`. Keep retired codes with `deprecated: true`: stored data still holds them.
- **Shared format or range** (ID card number, amount ≥ 0) → format / range value type. A property that references a value type writes no `range` / `length` / `pattern` / `unit` of its own.
- **One-off constraint** → inline in `### Property Constraints`.
- **Rules, not observations** → declare a range, pattern, length, `unique` or `required` only when a value that breaks it would be an error (a share lies between 0 and 1, an amount is not negative). The smallest and largest value seen so far, or a column that happens to have no gaps, is not a rule: the next load would break it. State a rule once: a pattern that fixes the length needs no `length`.
- **Time and place** → `Semantic` (`event_time`, `end_time`, `valid_from`, `valid_to`, `location`, `latitude` / `longitude`), plus `timezone` / `crs` when known.
- **Other names users call it** → `aliases` (definitions) and the `Aliases` column (properties).
- **Relations** → `reverse_name` when the reverse reads differently; `Cardinality` whenever known; `required` for "every X has a Y"; `verification: unconfirmed` for inferred links; `importance: secondary` + `fallback_for` for a path that fills gaps of a primary relation.
- **Retiring a definition** → `lifecycle: { status: deprecated, reason, replaced_by }`, never a name prefix like "【废弃】".
- **BKN 2.x** → none of the above exists; write what they would say in the descriptions (codes and meanings, units, time zone, "also called …", matching rules), leave out fallback-path and deprecated definitions. The table is in the spec.

## Naming conventions

- **ID**: lowercase, digits, underscores; **file**: `{id}.bkn` under the matching folder
- **Headings**: `#` network title, `##` definition (`## ObjectType: {name}`, `## ValueType: {name}`, …), `###` section, `####` logic property
- **Frontmatter**: `type`, `id`, `name`, plus only the fields the spec lists for that type

## Business rules placement

Rules must sit in spec-defined places so import persists them. Full wording: [references/SPECIFICATION.llm.md](references/SPECIFICATION.llm.md#业务规则放在哪里).

- **Network-level** — prose in `network.bkn` right after `# {title}`
- **Type-level** — prose in each type file after `## ObjectType:` / `## RelationType:` / … and **before** the first `###`; never in frontmatter
- **Property-level** — what a declaration can say (semantic, required, unit, enum, format, range) goes in the declaration; the **Description** column keeps only business meaning, calculation and caveats
- **No extra sections** — 3.0 rejects unknown `###` sections and frontmatter fields

## Validation checklist

- [ ] Spec version chosen; 3.0: `network.bkn` has `bkn_spec: "3.0"`; 2.x: no `bkn_spec`, no `value_types/`, no 3.0 fields, columns or sections
- [ ] `network.bkn` at root; body is only the title and description
- [ ] Every `.bkn` has valid YAML frontmatter (`type`, `id`, `name`) and no fields outside the spec
- [ ] Files live under folders matching `type` (`value_types/`, `object_types/`, …); filename = `{id}.bkn`; `## {Prefix}: {name}` matches `name`
- [ ] Every table was checked on its data for things inside its rows; each object type completes the sentence "one instance is one …"; one bound to a view has a key that is unique in the view and a relation from the row it came from; no two object types share a key unless their rows record different things
- [ ] An object type without a table has no `### Data Source`; when its records are to be kept on the platform, it has a primary key, its property names and types can be stored, and the push uses `--new-datasets` (see [Things without a table](#things-without-a-table))
- [ ] Object types whose rows record something that happened or was measured are in the concept group `event`
- [ ] Relations, actions, concept groups, `value_type`, `fallback_for` and `replaced_by` reference ids defined in the package
- [ ] `Semantic` values fit the property `Type` and appear at most once per definition; `end_time` has an `event_time`; `latitude` / `longitude` come in pairs
- [ ] Primary keys leave `Required` empty; no `Required: false`, `importance: primary` or `lifecycle.status: active` written out
- [ ] A property with `value_type` has no `range` / `length` / `pattern` / `unit`
- [ ] Parameter tables put `property` | `input` | `const` (or `source_identity` / `target_identity` in a relation operation) in `ValueFrom`, the property name or constant in `Value`, and the request position (`Query` / `Body` / …) in `Source`
- [ ] Every action has `### Operation Config` (required from OpenBKN 0.2.2, 2.x packages too): `object` actions bind an object and a creating one (`add`) has no trigger condition; `relation` actions name a relation that ends at the bound object and have one `source_identity` and one `target_identity` parameter; `tool` actions bind no object; a `tool` action that works on an object (a ticket for a machine) writes a trigger condition with only `object_type_id` and takes the object's properties with `ValueFrom` `property`; an `object` action that modifies or deletes, or a `tool` action on an object type, may name its objects by `operation_config.targets` `cypher` or `function` instead of a condition (Professional, 3.0 only): the `object` action then has no trigger condition, the `tool` action's has only `object_type_id`, and each rule parameter is `const` or `input` naming an `input` parameter
- [ ] Event classes (Professional, 3.0 only): `kinds: [event]` and one `### Event` YAML block, with no `Data Source`, `Data Properties`, `Logic Properties` or `Keys`; `handlings` has at most 10 entries, each action type once, `auto` only when `source: rule`, and an `auto` entry gives every input (`value_from` `const`, `property` — a data property or a logic property with no `input` parameter — or `event`: `id`, `title`, `severity`, `occurred_at`, `object_key`, `object_name` or `attributes.<key>`); a handling's action type binds the subject, or is a `tool` whose trigger condition is on the subject; `escalation` has `after_hours` (more than 0, at most 720) and `severity`, `action` or both (`action` only when `source: rule`); a `rule` class is recognized by one `type: event` action that binds the subject, names `event_class` and has a `Schedule` with `Timezone`
- [ ] An action that runs on an existing object uses `modify` or `delete` when it changes the object, or is a `tool` action whose trigger condition names the object type (`object_type_id`) when it only calls a tool for the object (a ticket for a machine); `add` creates a new object from values the caller fills in
- [ ] String constants are JSON strings (`"123"`, `"P1"`): a bare `123` or `true` is read as a number or boolean
- [ ] Condition YAML is written directly (no `condition:` wrapper); every YAML block parses
- [ ] Heading hierarchy has no skipped levels; no HTML comments or notes left inside sections
- [ ] Business rules only in allowed places (see [Business rules placement](#business-rules-placement))

## Output rules

1. Emit raw `.bkn` content — do not wrap the whole file in a fenced `markdown` block
2. Reuse IDs consistently across relations/actions/value types
3. IDs: lowercase + underscores; display text Chinese unless asked otherwise
4. Keep heading order and column names per spec

## Examples

- [references/examples/clinic-lab/](references/examples/clinic-lab/) — BKN 3.0: value types, property declarations, aliases, relation declarations and properties, lifecycle, fallback path, action, concept group
- [references/examples/clinic-lab-2.x/](references/examples/clinic-lab-2.x/) — the same network in BKN 2.x: no 3.0 declarations, their content in descriptions

## Delivered BKN: root SKILL.md

When you build a knowledge network directory `{network_dir}/`, add `{network_dir}/SKILL.md` at the root (alongside `network.bkn`). Short overview + **index tables with file paths** (value type | object | relation | action | path) so agents route to the right `.bkn` without scanning, and how to use the declarations (enum codes, fallback paths, deprecated definitions). Example: [references/examples/clinic-lab/SKILL.md](references/examples/clinic-lab/SKILL.md).
