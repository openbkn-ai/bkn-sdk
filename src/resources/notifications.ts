// Copyright (c) 2026 OpenBKN. All rights reserved.
// Licensed under the Apache License, Version 2.0. See the LICENSE file in the project root.

import {
  type ListNotificationsInput,
  type NotificationsUpdated,
  deleteMyNotifications,
  getMyNotificationSummary,
  listMyNotifications,
  markAllMyNotificationsRead,
  markMyNotificationsRead,
  markMyNotificationsSeen,
  markMyNotificationsUnread,
  purgeAllMyNotifications,
  purgeMyNotifications,
  restoreMyNotifications,
} from "../api/notifications.js";
/**
 * Notification resource surface — the signed-in user's own in-app
 * notifications (the Studio bell). Pure typed functions over
 * `api/notifications`; knows nothing about argv/stdout.
 */
import type { RequestContext } from "../types.js";

export function notifications(ctx: RequestContext) {
  return {
    /** One page, newest first. `q`/`source` narrow the page and `total` only. */
    list: (input?: ListNotificationsInput) => listMyNotifications(ctx, input),
    /** Unseen and unread counts (each stops at 100). */
    summary: () => getMyNotificationSummary(ctx),
    /** Every unseen notification up to `untilId` leaves the bell count; stays unread. */
    markSeen: (untilId: string) => markMyNotificationsSeen(ctx, untilId),
    /** Mark the listed ids read (and seen). */
    markRead: (ids: string[]) => markMyNotificationsRead(ctx, ids),
    /**
     * Mark every unread notification read, up to `untilId`. Without it, up to
     * the newest unread one now, so a notification arriving meanwhile stays
     * unread; resolves `{updated: 0}` without a write when nothing is unread.
     */
    markAllRead: async (untilId?: string): Promise<NotificationsUpdated> => {
      let until = untilId;
      if (!until) {
        const page = await listMyNotifications(ctx, { filter: "unread", limit: 1 });
        until = page.entries[0]?.id;
        if (!until) return { updated: 0 };
      }
      return markAllMyNotificationsRead(ctx, until);
    },
    /** Mark the listed ids unread again (closed ones are skipped). */
    markUnread: (ids: string[]) => markMyNotificationsUnread(ctx, ids),
    /** Move to the trash (deleted for good 30 days later). */
    delete: (ids: string[]) => deleteMyNotifications(ctx, ids),
    /** Take out of the trash. */
    restore: (ids: string[]) => restoreMyNotifications(ctx, ids),
    /** Delete the listed trash ids for good. Cannot be undone. */
    purge: (ids: string[]) => purgeMyNotifications(ctx, ids),
    /** Empty the whole trash. Cannot be undone. */
    purgeAll: () => purgeAllMyNotifications(ctx),
  };
}
