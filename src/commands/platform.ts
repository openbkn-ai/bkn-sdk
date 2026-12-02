// Copyright (c) 2026 OpenBKN. All rights reserved.
// Licensed under the Apache License, Version 2.0. See the LICENSE file in the project root.

/** `openbkn platform …` — what platform this is: version, edition, capabilities. */
import { Command } from "commander";
import { type PlatformInfo, platformInfo } from "../api/platform.js";
import { group, groupChildren, guide } from "../help/grouped-help.js";
import type { RequestContext } from "../types.js";
import { InputError } from "../utils/errors.js";
import { printJson } from "../utils/output.js";
import { clientFrom, outputOptions, platformOf, retryOptionsFrom } from "./_shared.js";

/**
 * The context to read with. Signed out is a state this command reports, not a
 * failure, so a missing token yields a tokenless context (the capabilities read
 * then answers 401 and says so) instead of the usual "No access token" error.
 */
function contextFor(cmd: Command): RequestContext {
  try {
    return clientFrom(cmd).ctx;
  } catch (error) {
    if (!(error instanceof InputError) || !error.message.startsWith("No access token")) throw error;
    const o = cmd.optsWithGlobals();
    const baseUrl = platformOf(o);
    if (!baseUrl) throw error;
    return { baseUrl, token: "", insecure: Boolean(o.insecure), ...retryOptionsFrom(o) };
  }
}

/** The human view: a short key/value table, with the reason wherever a part is unknown. */
export function renderPlatformInfo(info: PlatformInfo): string {
  const unknown = (reason: string | undefined): string =>
    reason ? `unknown (${reason})` : "unknown";
  const match =
    info.compatible === undefined
      ? "unknown"
      : info.compatible
        ? "match"
        : "MISMATCH (commands other than this one will refuse to run)";
  const rows: [string, string][] = [
    ["Base URL", info.baseUrl],
    ["Platform version", info.platformVersion ?? unknown(info.versionError)],
    ["SDK version", `${info.sdkVersion} (${match})`],
    ["Edition", info.edition ?? unknown(info.editionError)],
    ["Licensed", info.licensed === undefined ? "unknown" : String(info.licensed)],
    ["State", info.state ?? "unknown"],
    [
      "Capabilities",
      info.capabilities === undefined
        ? "unknown"
        : info.capabilities.length
          ? info.capabilities.join(", ")
          : "(none)",
    ],
  ];
  const pad = Math.max(...rows.map(([k]) => k.length));
  return rows.map(([k, v]) => `${k.padEnd(pad)}  ${v}`).join("\n");
}

export function platformCommand(): Command {
  const cmd = new Command("platform").description(
    "The platform itself: its version, its edition and what it can do",
  );

  cmd
    .command("info")
    .description(
      "Which platform is this: version, whether it matches the SDK, edition, capabilities",
    )
    .action(async (_opts, cmd: Command) => {
      const info = await platformInfo(contextFor(cmd));
      const out = outputOptions(cmd);
      if (out.json || out.compact) {
        printJson(info, out);
        return;
      }
      process.stdout.write(`${renderPlatformInfo(info)}\n`);
    });

  groupChildren(cmd, { READ: ["info"] });

  guide(
    cmd,
    `WHAT IT ANSWERS
  \`info\` reads the platform's version (no sign-in needed) and its edition, licence
  state and capabilities (needs a signed-in user). It is not blocked by the version
  check, so it works against a platform that does not match this SDK, and it exits 0
  with a reason for any part it could not read. \`--json\` returns every field,
  including the licence's raw feature list, limits and compiled-in extensions.

  Decide on \`edition\` and \`capabilities\` only. \`features\` is for display.`,
  );

  return group(cmd, "SIGN IN & SETTINGS");
}
