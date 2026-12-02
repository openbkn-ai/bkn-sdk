// Copyright (c) 2026 OpenBKN. All rights reserved.
// Licensed under the Apache License, Version 2.0. See the LICENSE file in the project root.

/** Platform facts resource surface: which version and edition are we talking to. */
import { platformInfo } from "../api/platform.js";
import type { RequestContext } from "../types.js";

export function platform(ctx: RequestContext) {
  return {
    /**
     * The platform's version, edition and capabilities. Not blocked by the
     * version preflight, so it also works against a platform that does not
     * match this SDK; an unreadable part is reported, not thrown.
     */
    info: () => platformInfo(ctx),
  };
}
