# Object Metric V1 public authoring contract

Expose the public JSON request shape for atomic, derived and composite metric
definitions from the public SDK. Ship an offline CLI schema command, generated
TypeScript definition types, and fixtures for all three metric kinds. Schema
discovery is local and works before authentication. The platform capabilities,
validation and preview endpoints remain authoritative for registered functions,
permissions, ontology references and cross-field semantic checks.

Use a versioned JSON Schema as the source for generated types. Preserve the
existing JSON pass-through for server validation and incomplete drafts. Add
the versioned-network read selectors and write preconditions needed to inspect
and edit metric drafts. Publish remains a server-authorized operation.

Keep the schema at the transport boundary. Discover registry values via capabilities; the enterprise service owns semantic validation.
