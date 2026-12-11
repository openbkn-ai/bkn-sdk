import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import type { Plugin } from "esbuild";
import { defineConfig } from "tsup";

/**
 * The browser entry (`@openbkn/bkn-sdk/browser`): one self-contained file a
 * page can load as is, dependencies included. Built after the Node entry, into
 * the same `dist/`, so it must not clean it.
 *
 * The client's modules import Node built-ins for what a page cannot do — files,
 * a login server, a child process. Those imports resolve here to stubs that
 * throw when called, so only the methods that need them fail. `node:crypto` is
 * the exception: requests need its random ids and hash, so it gets a real
 * implementation over Web Crypto.
 */
export default defineConfig({
  entry: { browser: "src/browser.ts" },
  format: ["esm"],
  platform: "browser",
  target: "es2022",
  dts: { entry: { browser: "src/browser.ts" } },
  clean: false,
  sourcemap: true,
  noExternal: [/.*/],
  // Left on, tsup would strip `node:` and mark the import external before the
  // stubs below could take it.
  removeNodeProtocol: false,
  inject: ["src/browser-shims/process.ts"],
  esbuildPlugins: [nodeStubs()],
});

const STUBBED = /^(node:.+|undici)$/;

function nodeStubs(): Plugin {
  return {
    name: "node-stubs",
    setup(build) {
      build.onResolve({ filter: STUBBED }, (args) =>
        args.path === "node:crypto"
          ? { path: join(process.cwd(), "src/browser-shims/crypto.ts") }
          : { path: args.path, namespace: "node-stub" },
      );
      build.onLoad({ filter: /.*/, namespace: "node-stub" }, (args) => ({
        contents: [
          `const stub = (name) => function () { throw new Error(\`${args.path}: \${name} is not available in the browser build of @openbkn/bkn-sdk.\`); };`,
          ...[...(importedNames().get(args.path) ?? [])].map(
            (name) => `export const ${name} = stub(${JSON.stringify(name)});`,
          ),
        ].join("\n"),
        loader: "js",
      }));
    },
  };
}

/** Every name a module in `src/` imports from each Node built-in (and undici). */
let names: Map<string, Set<string>> | undefined;
function importedNames(): Map<string, Set<string>> {
  if (names) return names;
  names = new Map();
  const imports = /import\s+(?:type\s+)?\{([^}]*)\}\s*from\s*"([^"]+)"/g;
  for (const file of sources("src")) {
    for (const [, list = "", from = ""] of readFileSync(file, "utf8").matchAll(imports)) {
      if (!STUBBED.test(from)) continue;
      const set = names.get(from) ?? new Set<string>();
      for (const item of list.split(",")) {
        const name = item
          .trim()
          .replace(/^type\s+/, "")
          .split(/\s+as\s+/)[0];
        if (name) set.add(name);
      }
      names.set(from, set);
    }
  }
  return names;
}

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sources(path);
    return path.endsWith(".ts") && !path.endsWith(".test.ts") ? [path] : [];
  });
}
