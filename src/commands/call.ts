// Copyright (c) 2026 OpenBKN. All rights reserved.
// Licensed under the Apache License, Version 2.0. See the LICENSE file in the project root.

/** `openbkn call`/`curl` — curl-style API passthrough with auth headers. */
import { Command } from "commander";
import { rawCall } from "../api/call.js";
import { lifecycleHint } from "../api/http.js";
import { resolveContext } from "../config/resolve.js";
import { group, guide } from "../help/grouped-help.js";
import { InputError } from "../utils/errors.js";
import { parseBigIntJSON } from "../utils/json-bigint.js";
import { printJson } from "../utils/output.js";
import { outputOptions, positiveInt, retryOptionsFrom, traceOptionsFrom } from "./_shared.js";
import { callBatch } from "./call-batch.js";

function collect(value: string, prev: string[]): string[] {
  prev.push(value);
  return prev;
}

export function callCommand(): Command {
  const cmd = new Command("call")
    .alias("curl")
    .description("Call any platform API endpoint directly (auth added)")
    .option("--batch", "read one JSON request per line from stdin and emit ordered JSON Lines")
    .option(
      "--timeout <seconds>",
      "per-request timeout in whole seconds (default 30)",
      positiveInt("--timeout", 2147483),
    )
    .argument("[url]", "API path (e.g. /api/...) or absolute URL on the current platform")
    .option("-X, --request <method>", "HTTP method")
    .option("-H, --header <header>", 'extra header "Name: value" (repeatable)', collect, [])
    .option("-d, --data <body>", "request body (sets JSON content-type if unset)")
    .option("--data-raw <body>", "alias for --data")
    .option(
      "-F, --form <field>",
      "multipart field key=value or key=@file (repeatable)",
      collect,
      [],
    )
    .option("-v, --verbose", "print request line to stderr")
    .action(async (url: string | undefined, opts, cmd: Command) => {
      if (
        opts.batch &&
        (url !== undefined ||
          opts.request !== undefined ||
          opts.header.length ||
          opts.form.length ||
          opts.data !== undefined ||
          opts.dataRaw !== undefined ||
          opts.verbose)
      ) {
        throw new InputError("--batch accepts only --timeout and global options");
      }
      if (!opts.batch && !url) throw new InputError("call requires a URL or --batch");
      const timeoutMs = opts.timeout === undefined ? undefined : opts.timeout * 1000;
      const g = cmd.optsWithGlobals();
      const trace = traceOptionsFrom(g);
      const ctx = resolveContext({
        baseUrl: g.baseUrl,
        token: g.token,
        user: g.user,
        insecure: g.insecure,
        versionCheckMode: "cli",
        ...retryOptionsFrom(g),
        ...(trace ? { trace } : {}),
      });
      if (url === undefined) {
        if (await callBatch(ctx, timeoutMs)) process.exitCode = 1;
        return;
      }
      const res = await rawCall(ctx, url, {
        timeoutMs,
        method: opts.request,
        header: opts.header,
        data: opts.data ?? opts.dataRaw,
        form: opts.form,
        verbose: opts.verbose,
      });

      // Pretty-print JSON bodies; pass anything else through verbatim.
      const out = outputOptions(cmd);
      try {
        printJson(parseBigIntJSON(res.body), out);
      } catch {
        process.stdout.write(res.body.endsWith("\n") ? res.body : `${res.body}\n`);
      }
      if (res.status >= 400) {
        // stderr, so a hint never contaminates the response the caller is
        // piping. `call` is a raw passthrough: it hands back the server's own
        // body, which names the problem but not the fix.
        const hint = res.hint ?? lifecycleHint(res.body);
        if (hint) console.error(hint);
        process.exitCode = 1;
      }
    });

  guide(
    cmd,
    `WHEN TO USE THIS
  Anything the named commands do not cover: services with no command group yet
  (bkn-agent, execution-factory operators and sandbox functions, MCP registration,
  skill index builds), and endpoints newer than this CLI.

BATCH MODE
  openbkn call --batch --timeout 90
  Send one JSON object per line, e.g. {"url":"/api/bkn-backend/v1/health","method":"GET"}.
  Use a platform /api/ path. Optional data is a string, sent literally as the body.
  Each nonblank line returns {status,body} with a string body or {status:0,error}.
  Later lines still run after errors. Exit status is nonzero if any request failed.

FINDING THE PATH
  Every service's API is documented at https://openbkn-ai.github.io/bkn-foundry/ —
  read the path and request body there rather than guessing. Authentication and
  TLS flags are injected the same way as for any other command.`,
  );
  return group(cmd, "RAW API");
}
