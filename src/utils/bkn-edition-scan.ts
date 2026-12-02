// Copyright (c) 2026 OpenBKN. All rights reserved.
// Licensed under the Apache License, Version 2.0. See the LICENSE file in the project root.

/**
 * What a local BKN directory holds that a Community platform refuses: action
 * types, event classes (`kinds` includes `event`) and object metrics. Offline
 * and cheap, so `bkn push` can decide whether the edition is worth reading.
 */
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

export interface EditionBoundContent {
  actionTypes: number;
  eventClasses: number;
  objectMetrics: number;
}

function entries(dir: string, suffix?: string): string[] {
  if (!existsSync(dir) || !statSync(dir).isDirectory()) return [];
  return readdirSync(dir)
    .filter((name) => !name.startsWith(".") && (!suffix || name.endsWith(suffix)))
    .map((name) => join(dir, name));
}

/** True when a `.bkn` file's frontmatter lists `event` under `kinds`. */
function declaresEventKind(text: string): boolean {
  if (!text.startsWith("---")) return false;
  const end = text.indexOf("\n---", 3);
  if (end === -1) return false;
  // CRLF files and an indented key read as `bkn validate` reads them.
  const lines = text.slice(3, end).split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const m = (lines[i] ?? "").match(/^\s*kinds\s*:\s*(.*?)\s*$/);
    if (!m) continue;
    const inline = (m[1] ?? "").trim();
    if (inline) return inline.split(/[\s,[\]"']+/).includes("event");
    // Block list: the `- event` lines that follow.
    for (let j = i + 1; j < lines.length; j++) {
      const item = (lines[j] ?? "").match(/^\s*-\s*["']?([^"'\s]+)["']?\s*$/);
      if (!item) break;
      if (item[1] === "event") return true;
    }
    return false;
  }
  return false;
}

/** Count the edition-bound definitions in a BKN directory. Never throws on unreadable files. */
export function scanEditionBoundContent(dir: string): EditionBoundContent {
  let eventClasses = 0;
  for (const file of entries(join(dir, "object_types"), ".bkn")) {
    try {
      if (declaresEventKind(readFileSync(file, "utf8"))) eventClasses++;
    } catch {
      // Unreadable here is reported by validation; it does not decide a warning.
    }
  }
  return {
    actionTypes: entries(join(dir, "action_types"), ".bkn").length,
    eventClasses,
    objectMetrics: entries(join(dir, "object_metrics")).length,
  };
}

/** "2 action types, 1 event class and 3 object metrics", or "" when there are none. */
export function describeEditionBoundContent(c: EditionBoundContent): string {
  const parts = [
    c.actionTypes ? `${c.actionTypes} action type${c.actionTypes === 1 ? "" : "s"}` : "",
    c.eventClasses ? `${c.eventClasses} event class${c.eventClasses === 1 ? "" : "es"}` : "",
    c.objectMetrics ? `${c.objectMetrics} object metric${c.objectMetrics === 1 ? "" : "s"}` : "",
  ].filter(Boolean);
  if (parts.length <= 1) return parts.join("");
  return `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}`;
}
