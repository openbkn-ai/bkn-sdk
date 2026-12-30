// Copyright (c) 2026 OpenBKN. All rights reserved.
// Licensed under the Apache License, Version 2.0. See the LICENSE file in the project root.

/** What the commands that let a model draft rules and terms share. */
import { readFileSync } from "node:fs";
import { basename } from "node:path";
import type { BusinessKnowledgeDraftRequest } from "../api/kn-drafting.js";
import { InputError } from "../utils/errors.js";
import { type Flag, type Options, bodyFlags, flag } from "./_leaf.js";
import { readBody } from "./_shared.js";

/** The platform's limit on the text of one run. */
const MAX_TEXT = 20_000;

export const textFlags: Flag[] = [
  flag("--text <text>", "the text to work on"),
  flag("--text-file <path>", "read the text from a UTF-8 file, at most 20000 characters"),
];
export const draftFlags: Flag[] = [
  flag("--model <id>", "chat model to use (default: the platform's)"),
  ...bodyFlags('more request fields, such as {"targets":[{"kind":"object_type","id":…,"name":…}]}'),
];

/** The fields of the flags, over those of `--body`. */
export function draftRequest(
  task: BusinessKnowledgeDraftRequest["task"],
  o: Options,
): BusinessKnowledgeDraftRequest {
  if (o.text !== undefined && o.textFile !== undefined) {
    throw new InputError("Give --text or --text-file, not both.");
  }
  const text: string | undefined = o.textFile ? readFileSync(o.textFile, "utf8") : o.text;
  if (text !== undefined && text.length > MAX_TEXT) {
    throw new InputError(
      `The text has ${text.length} characters; one run takes ${MAX_TEXT}. Split it and run once per part.`,
    );
  }
  const body = (o.body || o.bodyFile ? readBody(o) : {}) as Record<string, unknown>;
  const read = task === "extract_rules" || task === "extract_terms";
  return {
    ...(read
      ? {
          source: {
            kind: o.textFile ? "file" : "text",
            name: o.textFile ? basename(o.textFile) : "text",
            segment: "1",
          },
        }
      : {}),
    ...body,
    ...(text === undefined ? {} : { text }),
    ...(o.model ? { model_id: o.model } : {}),
    task,
  };
}

/** Refuse a run without a text here: the platform would name only the field. */
export function draftFromText(
  task: BusinessKnowledgeDraftRequest["task"],
  o: Options,
): BusinessKnowledgeDraftRequest {
  const request = draftRequest(task, o);
  if (!request.text) throw new InputError("Give the text with --text or --text-file.");
  return request;
}
