// Copyright (c) 2026 OpenBKN. All rights reserved.
// Licensed under the Apache License, Version 2.0. See the LICENSE file in the project root.

/**
 * `process` for the browser bundle, injected into every module that names it.
 * A page has no environment: each `process.env.BKN_*` read finds nothing, as
 * an unset variable would on Node.
 */
export const process = { env: {} as Record<string, string | undefined>, platform: "browser" };
