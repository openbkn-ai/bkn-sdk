# Project file construction CLI

The TypeScript SDK supports scoped construction. The CLI only exposes the raw API for this workflow. Add a Professional project group that uses the SDK's saved session and typed methods.

Use an explicit list of pinned file references for scoped work. Require the round and draft revision in the selection and compare them with the current project. Check each reference against the configured fact sources before submission. Refuse an empty, duplicate or stale selection. Keep the existing server-side revision checks. Do not fall back to a full project build. Keep configuration separate from execution and use the SDK's JSON parser for large identifiers.

Return the accepted workflow directly. Provide separate commands for progress, issues, evidence, draft records, links and validation so the operator can resume after a disconnect. Leave release decisions to the operator.
