# `openbkn app`: Workshop apps in a person's own Agent

One command, run once by the person's Agent, makes the person's Workshop apps usable from it without anyone saying "card". The whole design is in bkn-docs, `docs/foundry/workshop/design/card-mode.md`, sections 7.4 and 7.5; this is what it means here.

- **Source.** `GET /api/workshop/v1/me/agent-entry` returns the apps, a skill made from them, and an MCP address for the chosen ones. The CLI writes no text of its own into the skill, apart from pinning its version in the commands the skill names.
- **Connection.** Clients start `openbkn app mcp`, a relay from stdin/stdout to that address. So no token is in a client's configuration, a renewed login counts at once, and a self-signed certificate works in clients that have no setting for it.
- **Record.** `~/.bkn/app-connection.json` holds the platform, the user, the apps and the skill's digest. The clients' configuration stays the same when the apps change, so a client does not ask for trust again.
- **When the platform gives no answer** the relay still answers `initialize` and `tools/list`, from what it was told when connecting. Otherwise a client drops the connection, and nobody learns that the login has expired. A tool call then says what to do.
- **What is ours** is the skill named `openbkn-my-work`, and the connection of that name that starts `app mcp` or points at the Workshop address. Anything else of that name stops `connect` before it writes, and stays on `disconnect`.
- **No command confirms a card.** The CLI runs as the user, so an Agent could confirm in their place.
- **npx.** A connection made through npx starts npx again, with this version pinned and `--prefer-offline`: without it every start asks the registry, and hangs while that cannot be reached.
