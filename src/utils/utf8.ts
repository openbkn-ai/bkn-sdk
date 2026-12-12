// Copyright (c) 2026 OpenBKN. All rights reserved.
// Licensed under the Apache License, Version 2.0. See the LICENSE file in the project root.

const encoder = new TextEncoder();

/** UTF-8 size of a string. `Buffer.byteLength` without `Buffer`, so the browser entry can count too. */
export function utf8ByteLength(value: string): number {
  return encoder.encode(value).byteLength;
}
