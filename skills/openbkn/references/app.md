# app — your Workshop apps, in your own Agent

The Workshop apps the signed-in user may use (Enterprise edition, platform
0.3.1+), and one command that brings them into the Agents on this computer:
Claude Code, WorkBuddy and Codex, where they are installed.

| Command | Notes |
|---------|-------|
| `app connect [url] [--app <id>]… [--lang zh-CN\|en-US]` | Signs in if needed (opens the browser), writes one skill and one connection, both named `openbkn-my-work`. Without `--app` it takes the apps that have open tasks, or are published with a description. Run it again to update; without a url it uses the same platform. |
| `app list` | → `{entries, note}`. What each app handles, its open tasks, whether it is `connected`. `note` says how to connect, or that something has changed since. |
| `app cards <app-id>` | → `{entries}`. The situations the app has cards for: `name`, `event_type`, `when`. |
| `app disconnect` | Takes out that skill and that connection, nothing else. The login stays. |
| `app mcp` | The connection itself. A client starts it; never run it by hand. |

`list` and `cards` read the connected platform and user, unless `--base-url`,
`--user`, `--token` or their environment variables name another.

## From one sentence

The user pastes this from Studio's app list, or only knows the address:

```bash
npx -y "@openbkn/bkn-sdk@0.3.1-0 - 0.3.1" app connect https://your-platform      # -k for a self-signed certificate
```

1. Run it. If a browser opens, the user signs in there; wait for the command.
2. Tell the user what is left for them, from the end of the output: allow the
   connection in the client, and start a new conversation.
3. From then on the skill `openbkn-my-work` says how to work. Do not read cards
   or confirm through this CLI.

## Rules

- **Only the user confirms a card**, by clicking in it. There is no command for
  it, and none may be made up with `openbkn call` or by running the action.
- Nothing secret is written into the skill or a client's configuration; the
  connection uses the login saved on this computer.
- The connection answers "The login to OpenBKN has expired": run
  `app connect` again, which opens the browser.
- "The platform runs X, this command is for Y": run the command it names. A
  platform takes the CLI of its own version.
- "is another skill of that name" / "already has another connection named …":
  it was not made by this command. Ask the user before moving it.
- A client that is not one of the three: `--json app connect` returns the
  connection as `connection.mcpServers`, to be added there.

SDK: `client.workshop.agentEntry({ apps, language })` → `{apps, skill, mcp_path}`.
