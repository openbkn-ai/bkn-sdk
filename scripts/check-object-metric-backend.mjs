// Copyright (c) 2026 OpenBKN. All rights reserved.
// Licensed under the Apache License, Version 2.0. See the LICENSE file in the project root.

import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

if (!process.argv[2]) {
  throw new Error("Usage: node scripts/check-object-metric-backend.mjs <openbkn-ee checkout>");
}
const backend = resolve(process.argv[2], "adp/bkn/bkn-backend");
const fixtures = resolve("schemas/object-metrics-v1");
const temporary = mkdtempSync(join(tmpdir(), "object-metric-backend-"));
try {
  const test = join(temporary, "sdk_authoring_test.go");
  writeFileSync(
    test,
    `package objectmetric

import (
  "bytes"
  "encoding/json"
  "os"
  "path/filepath"
  "testing"

  "github.com/openbkn-ai/bkn-foundry/adp/bkn/bkn-backend/server/interfaces"
)

func TestSDKObjectMetricAuthoringFixtures(t *testing.T) {
  for _, kind := range []string{"atomic", "derived", "composite"} {
    t.Run(kind, func(t *testing.T) {
      raw, err := os.ReadFile(filepath.Join(os.Getenv("SDK_METRIC_FIXTURES"), kind+".json"))
      if err != nil { t.Fatal(err) }
      decoder := json.NewDecoder(bytes.NewReader(raw))
      decoder.UseNumber()
      decoder.DisallowUnknownFields()
      var definition interfaces.ObjectMetricDefinitionV1
      if err := decoder.Decode(&definition); err != nil { t.Fatal(err) }
      if issues := ValidateObjectMetricDefinitionV1(&definition); len(issues) != 0 {
        t.Fatalf("invalid SDK example: %+v", issues)
      }
    })
  }
}
`,
  );
  const overlay = join(temporary, "overlay.json");
  writeFileSync(
    overlay,
    JSON.stringify({ Replace: { [join(backend, "objectmetric", "sdk_authoring_test.go")]: test } }),
  );
  execFileSync(
    "go",
    [
      "test",
      "-p",
      "2",
      "-overlay",
      overlay,
      "./objectmetric",
      "-run",
      "^TestSDKObjectMetricAuthoringFixtures$",
      "-count=1",
    ],
    {
      cwd: backend,
      stdio: "inherit",
      env: { ...process.env, GOWORK: "off", SDK_METRIC_FIXTURES: fixtures },
    },
  );
} finally {
  rmSync(temporary, { recursive: true, force: true });
}
