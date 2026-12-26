# Project file build

1. Match the construction API to SDK methods and expose the file workflow with CLI help, ID sources and a read-only service probe.
2. Verify explicit scope, large identifiers and refusal of stale inputs with mocked requests. Run lint, unit tests and the packaged CLI.
3. With an authorized project owner, read the original project and confirm the four file revisions. Configure a separate project with just those sources and run the scoped workflow. Inspect unresolved issues, draft records and links, then validate the draft. Record any remaining service gaps separately.

Live findings: old pinned content returned HTTP 410 and the project detail endpoint for file concepts returned 422. Added version checks, per-file summaries and workflow and task item inspection for diagnosis. New projects can use the latest readable versions after checking their file IDs and names. Retry uses the server's saved scope.
