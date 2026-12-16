// Copyright (c) 2026 OpenBKN. All rights reserved.
// Licensed under the Apache License, Version 2.0. See the LICENSE file in the project root.

/**
 * In-app notifications API (`/api/notify/v1/me/notifications`, bkn-notify).
 * Every call reads and changes only the token's own account; ids of other
 * accounts are skipped, never reported. The batch operations skip
 * notifications not in the state they act on and answer with the number
 * actually changed, so repeating one is harmless. Ids are decimal strings so
 * JavaScript keeps every digit. Contract: bkn-foundry
 * `docs/api/bkn-notify/notifications.yaml`.
 */
import type { RequestContext } from "../types.js";
import { request } from "./http.js";

const BASE = "/api/notify/v1/me/notifications";

/** Which notifications a list returns: `all` and `unread` leave out the trash. */
export type NotificationFilter = "all" | "unread" | "trash";

export interface NotificationAction {
  id: string;
  fallback_label: string;
  /** Studio in-app path, without the Studio route root. */
  link: string;
}

export interface Notification {
  id: string;
  /** The publishing service, by its Helm chart name (e.g. `bkn-safe`). */
  source: string;
  /** The notification type; Studio picks the text template by it. */
  kind: string;
  params: Record<string, string>;
  /** Shown when there is no template for the kind. */
  fallback_title: string;
  link: string | null;
  actions: NotificationAction[];
  /** The item is in the todo count, so the bell does not count it again. */
  todo_reminder: boolean;
  /** How many times the same thing happened while this stayed unread; 1 = once. */
  repeat_count: number;
  created_at: string;
  seen_at: string | null;
  read_at: string | null;
  /** Set when the item is over ("handled"). */
  closed_at: string | null;
  /** Set while the notification is in the trash. */
  deleted_at: string | null;
  expire_at: string;
}

export interface NotificationList {
  entries: Notification[];
  /** Notifications matching the filter and the search. */
  total: number;
  /** Pass as `cursor` for the next page; null on the last page. */
  next_cursor: string | null;
}

export interface NotificationSummary {
  /** Unseen, outside the trash, without todo reminders. Stops at 100. */
  unseen_count: number;
  /** Unread, outside the trash, with todo reminders. Stops at 100. */
  unread_count: number;
}

/** Response of every batch operation. */
export interface NotificationsUpdated {
  /** Notifications actually changed. */
  updated: number;
}

export interface ListNotificationsInput {
  filter?: NotificationFilter;
  /** Text in a `params` value or `fallback_title`, ignoring case. Narrows the list and `total` only. */
  q?: string;
  /** One publishing service's notifications, by its chart name. */
  source?: string;
  /** 1–100, default 50. */
  limit?: number;
  /** The `next_cursor` of the previous page. */
  cursor?: string;
}

/** GET /me/notifications — one page, newest first. */
export function listMyNotifications(
  ctx: RequestContext,
  input: ListNotificationsInput = {},
): Promise<NotificationList> {
  return request(ctx, BASE, {
    query: {
      filter: input.filter,
      q: input.q || undefined,
      source: input.source || undefined,
      limit: input.limit,
      cursor: input.cursor || undefined,
    },
  });
}

/** GET /me/notifications/summary — unseen and unread counts (each stops at 100). */
export function getMyNotificationSummary(ctx: RequestContext): Promise<NotificationSummary> {
  return request(ctx, `${BASE}/summary`);
}

function post(ctx: RequestContext, op: string, body: object): Promise<NotificationsUpdated> {
  return request(ctx, `${BASE}/${op}`, { method: "POST", body });
}

/** POST /me/notifications/seen — every unseen notification up to `untilId` leaves the bell count. */
export function markMyNotificationsSeen(
  ctx: RequestContext,
  untilId: string,
): Promise<NotificationsUpdated> {
  return post(ctx, "seen", { until_id: untilId });
}

/** POST /me/notifications/read — the listed ids (also marked seen). */
export function markMyNotificationsRead(
  ctx: RequestContext,
  ids: string[],
): Promise<NotificationsUpdated> {
  return post(ctx, "read", { ids });
}

/** POST /me/notifications/read `{all, until_id}` — every unread notification up to `untilId`. */
export function markAllMyNotificationsRead(
  ctx: RequestContext,
  untilId: string,
): Promise<NotificationsUpdated> {
  return post(ctx, "read", { all: true, until_id: untilId });
}

/** POST /me/notifications/unread — closed notifications cannot be marked unread. */
export function markMyNotificationsUnread(
  ctx: RequestContext,
  ids: string[],
): Promise<NotificationsUpdated> {
  return post(ctx, "unread", { ids });
}

/** POST /me/notifications/delete — move to the trash; deleted for good 30 days later. */
export function deleteMyNotifications(
  ctx: RequestContext,
  ids: string[],
): Promise<NotificationsUpdated> {
  return post(ctx, "delete", { ids });
}

/** POST /me/notifications/restore — take out of the trash; kept at least 30 more days. */
export function restoreMyNotifications(
  ctx: RequestContext,
  ids: string[],
): Promise<NotificationsUpdated> {
  return post(ctx, "restore", { ids });
}

/** POST /me/notifications/purge — delete the listed ids in the trash for good. Cannot be undone. */
export function purgeMyNotifications(
  ctx: RequestContext,
  ids: string[],
): Promise<NotificationsUpdated> {
  return post(ctx, "purge", { ids });
}

/** POST /me/notifications/purge `{all}` — empty the whole trash. Cannot be undone. */
export function purgeAllMyNotifications(ctx: RequestContext): Promise<NotificationsUpdated> {
  return post(ctx, "purge", { all: true });
}
