# Notification SDK and CLI

Expose the signed-in user's own in-app notifications (bkn-notify, the list behind the Studio bell) as `client.notifications` and an `openbkn notification` group (alias `notify`). The contract is bkn-foundry `docs/api/bkn-notify/notifications.yaml` under `/api/notify/v1`; the service ships with core 0.3.0, so every edition has it and no edition gate applies.

| CLI | SDK | Route |
| --- | --- | --- |
| `list [--filter all\|unread\|trash] [--q] [--source] [--limit] [--cursor]` | `list(input)` | `GET /me/notifications` |
| `summary` | `summary()` | `GET /me/notifications/summary` |
| `seen <until-id>` | `markSeen(untilId)` | `POST …/seen` |
| `read <ids...>` / `read --all [--until-id]` | `markRead(ids)` / `markAllRead(untilId?)` | `POST …/read` |
| `unread <ids...>` | `markUnread(ids)` | `POST …/unread` |
| `delete <ids...>` | `delete(ids)` | `POST …/delete` |
| `restore <ids...>` | `restore(ids)` | `POST …/restore` |
| `purge <ids...>` / `purge --all --yes` | `purge(ids)` / `purgeAll()` | `POST …/purge` |

Decisions:

- Ids stay decimal strings, as the API sends them. The CLI refuses a non-integer id and more than 100 ids before sending, so a typo is an input error rather than a 400.
- The server needs `until_id` with `read` `all`. Without `--until-id`, `markAllRead` reads up to the newest unread notification at the time of the call, as Studio does, so one that arrives meanwhile stays unread; with nothing unread it writes nothing.
- `purge --all` empties the trash for good, so it refuses to run without `--yes`.
- The human list view shows id, state (unread / read / handled / trash), source, kind, the fallback title and `repeat_count` as `times`, plus the cursor for the next page. Studio renders the real title from `kind` in the browser; `--json`/`--full` print the page unchanged.
- Publishing (`/api/notify/in/v1`) is an in-cluster interface for services and is not exposed.
