# notification — your in-app notifications (`notify`)

The signed-in user's own notifications, the list behind the Studio bell
(service bkn-notify, `/api/notify/v1/me/notifications`, platform 0.3.0+).
Every command reads and changes only the caller's notifications; ids of other
accounts are skipped, never reported. Any user token works, including an
AppKey (`bak_…`).

| Command | Notes |
|---------|-------|
| `notification list [--filter all\|unread\|trash] [--q <text>] [--source <service>] [--limit <n>] [--cursor <c>]` | Newest first → `{entries, total, next_cursor}`. `all`/`unread` leave out the trash. `--q` matches the fallback title or a parameter value, ignoring case; `--source` keeps one publishing service (chart name, e.g. `vega-backend`). Both narrow the page and `total` only. Page with `--cursor <next_cursor>`; `null` = last page. |
| `notification summary` | `{unseen_count, unread_count}`, each stops at 100. `unseen_count` leaves out todo reminders. |
| `notification seen <until-id>` | Everything unseen up to the id leaves the bell count; it stays unread. |
| `notification read <ids...>` | Mark read (and seen). |
| `notification read --all [--until-id <id>]` | Every unread one, up to the id; without it, up to the newest unread one now. |
| `notification unread <ids...>` | Unread again. Handled (closed) ones are skipped. |
| `notification delete <ids...>` (alias `rm`) | To the trash; deleted for good 30 days later. |
| `notification restore <ids...>` | Out of the trash. |
| `notification purge <ids...>` | Delete trash items for good. **Cannot be undone.** |
| `notification purge --all --yes` | Empty the whole trash. Refuses without `--yes`. |

Every write answers `{updated: <n>}`, the number actually changed. Items not in
the state an operation acts on are skipped, so repeating a command is harmless
and `updated: 0` is not an error. Ids are decimal strings; at most 100 per call.

## Reading an entry

- `kind` names the notification type (e.g. `vega-backend.build_task.failed`);
  Studio renders the shown text from it, so the CLI shows `fallback_title`.
- `repeat_count` (the `times` column): how many times the same thing happened
  while it stayed unread; the fields are those of the newest occurrence.
- `link` and `actions[].link` are Studio in-app paths. Actions only navigate;
  do the work with the matching command, not through the notification.
- State: `read_at` null = unread; `closed_at` set = handled; `deleted_at` set =
  in the trash. A todo reminder (`todo_reminder: true`) is already in the todo
  count.

```bash
openbkn notify summary
openbkn notify list --filter unread --source vega-backend
openbkn notify read 1042 1040
openbkn notify read --all
openbkn --json notify list --q 报废 --limit 100
```

SDK: `client.notifications.list({filter, q, source, limit, cursor})`,
`summary()`, `markSeen(id)`, `markRead(ids)`, `markAllRead(untilId?)`,
`markUnread(ids)`, `delete(ids)`, `restore(ids)`, `purge(ids)`, `purgeAll()`.
