// Copyright (c) 2026 OpenBKN. All rights reserved.
// Licensed under the Apache License, Version 2.0. See the LICENSE file in the project root.

/**
 * `openbkn notification …` (alias `notify`) — the signed-in user's own in-app
 * notifications, the ones behind the Studio bell. Every command reads and
 * changes only the caller's notifications; the batch commands answer with the
 * number actually changed, so repeating one is harmless.
 */
import { Command } from "commander";
import type { Notification, NotificationList } from "../api/notifications.js";
import { group, groupChildren } from "../help/grouped-help.js";
import { InputError } from "../utils/errors.js";
import { type OutputOptions, printJson } from "../utils/output.js";
import { clientFrom, oneOf, outputOptions, positiveInt } from "./_shared.js";

/** The service takes at most this many ids per call. */
const MAX_IDS = 100;
const ID = /^[1-9][0-9]*$/;

/** Validate ids before sending, so a typo is an input error, not a 400. */
function idList(ids: string[]): string[] {
  const bad = ids.filter((id) => !ID.test(id));
  if (bad.length > 0) {
    throw new InputError(`Notification ids are positive integers (got '${bad.join("', '")}').`);
  }
  if (ids.length > MAX_IDS) {
    throw new InputError(`At most ${MAX_IDS} ids per call (got ${ids.length}).`);
  }
  return ids;
}

/** `name` is how the caller gave it: `<until-id>` for `seen`, `--until-id` for `read --all`. */
function untilId(value: string, name: string): string {
  if (!ID.test(value)) {
    throw new InputError(`${name} must be a notification id (got '${value}').`);
  }
  return value;
}

function stateOf(n: Notification): string {
  if (n.deleted_at) return "trash";
  if (n.closed_at) return n.read_at ? "handled" : "handled, unread";
  return n.read_at ? "read" : "unread";
}

/**
 * Human view of a page: the columns a person scans, the title from the
 * fallback text (Studio renders the real text from `kind` in the browser), and
 * how to get the next page. `--json`/`--compact`/`--full` print the page as is.
 */
function printPage(page: NotificationList, out: OutputOptions): void {
  if (out.json || out.compact || out.full) {
    printJson(page, out);
    return;
  }
  printJson(
    {
      entries: page.entries.map((n) => ({
        id: n.id,
        state: stateOf(n),
        source: n.source,
        kind: n.kind,
        title: n.fallback_title,
        times: n.repeat_count,
        created_at: n.created_at,
      })),
    },
    out,
  );
  // Only a page with more after it gets a footer: a later page holds fewer
  // than `total`, which "N of total" would misread as a short fetch.
  if (page.entries.length > 0 && page.next_cursor) {
    process.stdout.write(
      `${page.entries.length} shown (total ${page.total}); next page: --cursor ${page.next_cursor}\n`,
    );
  }
}

export function notificationCommand(): Command {
  const cmd = new Command("notification")
    .alias("notify")
    .description("Your in-app notifications: the list behind the Studio bell");

  cmd
    .command("list")
    .description("List your notifications, newest first → {entries, total, next_cursor}")
    .option(
      "--filter <f>",
      "all | unread | trash (all and unread leave out the trash)",
      oneOf("--filter", ["all", "unread", "trash"] as const),
    )
    .option("--q <text>", "keep those with this text in the title or a parameter, ignoring case")
    .option(
      "--source <service>",
      "keep one publishing service's, by chart name (e.g. vega-backend)",
    )
    .option("--limit <n>", "page size, 1–100 (default 50)", positiveInt("--limit", 100))
    .option("--cursor <c>", "next_cursor of the previous page")
    .action(async (opts, c: Command) => {
      const page = await clientFrom(c).notifications.list({
        filter: opts.filter,
        q: opts.q,
        source: opts.source,
        limit: opts.limit,
        cursor: opts.cursor,
      });
      printPage(page, outputOptions(c));
    });

  cmd
    .command("summary")
    .description(
      "Count unseen and unread notifications (each stops at 100) → {unseen_count, unread_count}",
    )
    .action(async (_opts, c: Command) => {
      printJson(await clientFrom(c).notifications.summary(), outputOptions(c));
    });

  cmd
    .command("seen <until-id>")
    .description("Mark every unseen notification up to an id as seen; they stay unread → {updated}")
    .action(async (until: string, _opts, c: Command) => {
      printJson(
        await clientFrom(c).notifications.markSeen(untilId(until, "<until-id>")),
        outputOptions(c),
      );
    });

  cmd
    .command("read [ids...]")
    .description("Mark notifications read, or with --all every unread one → {updated}")
    .option("--all", "every unread notification, up to the newest unread one now")
    .option("--until-id <id>", "with --all: only up to this id")
    .action(async (ids: string[], opts, c: Command) => {
      const n = clientFrom(c).notifications;
      if (opts.all) {
        if (ids.length > 0) throw new InputError("Give ids or --all, not both.");
        const until = opts.untilId === undefined ? undefined : untilId(opts.untilId, "--until-id");
        printJson(await n.markAllRead(until), outputOptions(c));
        return;
      }
      if (opts.untilId !== undefined) throw new InputError("--until-id goes with --all.");
      if (ids.length === 0) throw new InputError("Give notification ids, or --all.");
      printJson(await n.markRead(idList(ids)), outputOptions(c));
    });

  cmd
    .command("unread <ids...>")
    .description("Mark notifications unread again; handled ones are skipped → {updated}")
    .action(async (ids: string[], _opts, c: Command) => {
      printJson(await clientFrom(c).notifications.markUnread(idList(ids)), outputOptions(c));
    });

  cmd
    .command("delete <ids...>")
    .alias("rm")
    .description("Move notifications to the trash; deleted for good 30 days later → {updated}")
    .action(async (ids: string[], _opts, c: Command) => {
      printJson(await clientFrom(c).notifications.delete(idList(ids)), outputOptions(c));
    });

  cmd
    .command("restore <ids...>")
    .description("Take notifications out of the trash → {updated}")
    .action(async (ids: string[], _opts, c: Command) => {
      printJson(await clientFrom(c).notifications.restore(idList(ids)), outputOptions(c));
    });

  cmd
    .command("purge [ids...]")
    .description(
      "Delete notifications in the trash for good, or with --all the whole trash → {updated}",
    )
    .option("--all", "the whole trash (needs --yes)")
    .option("-y, --yes", "confirm --all; it cannot be undone")
    .action(async (ids: string[], opts, c: Command) => {
      const n = clientFrom(c).notifications;
      if (opts.all) {
        if (ids.length > 0) throw new InputError("Give ids or --all, not both.");
        if (!opts.yes) {
          throw new InputError(
            "purge --all empties the whole trash for good; add --yes to confirm.",
          );
        }
        printJson(await n.purgeAll(), outputOptions(c));
        return;
      }
      if (ids.length === 0) throw new InputError("Give notification ids in the trash, or --all.");
      printJson(await n.purge(idList(ids)), outputOptions(c));
    });

  groupChildren(cmd, {
    READ: ["list", "summary"],
    WRITE: ["seen", "read", "unread", "delete", "restore", "purge"],
  });

  return group(cmd, "SIGN IN & SETTINGS");
}
