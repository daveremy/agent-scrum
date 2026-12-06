// copy-closure.ts: the files a scratch copy needs to run the given entry files.
// The --breaks runs of test-team-reconcile.sh and test-team-carryover.sh copy the scripts they test
// into a scratch directory. A hand-written copy list misses a module a script imports later, and a
// break then goes red for a missing file instead of the line it reverts. This builds the list.
// Zero dependencies.
//
//   node scripts/lib/teams/copy-closure.ts <root> <entry>...   prints the closure, one path per line
//
// Entries are paths relative to <root>. A .ts entry is read for its static `import ... from "./x.ts"`,
// `export ... from "./x.ts"` and `import "./x.ts"` lines whose specifier is relative; each target is
// followed in turn, so a cycle ends. A type-only import is followed too (copying one file too many
// cannot turn a break red for the wrong reason). A non-relative specifier is ignored, and so is a
// relative one that is not a .ts file. Any other entry (a shell script, a config file) is printed as it
// is and not read. A dynamic import() is not followed: name its target as an entry.
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { dirname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";

const IMPORT_FROM = /^[ \t]*(?:import|export)\b[^"'`;]*?\bfrom\s*["'](\.{1,2}\/[^"']+\.ts)["']/gm;
const IMPORT_BARE = /^[ \t]*import\s*["'](\.{1,2}\/[^"']+\.ts)["']/gm;

export function relativeImports(source: string): string[] {
  return [...source.matchAll(IMPORT_FROM), ...source.matchAll(IMPORT_BARE)].map((m) => m[1]);
}

export function copyClosure(root: string, entries: string[]): string[] {
  const seen = new Set<string>();
  const queue = entries.map((e) => normalize(e));
  for (let file = queue.pop(); file !== undefined; file = queue.pop()) {
    if (seen.has(file)) continue;
    const abs = join(root, file);
    if (!existsSync(abs)) throw new Error(`copy-closure: ${abs} does not exist`);
    seen.add(file);
    if (!file.endsWith(".ts")) continue;
    for (const spec of relativeImports(readFileSync(abs, "utf8"))) queue.push(normalize(join(dirname(file), spec)));
  }
  return [...seen].sort();
}

let direct = false;
try {
  direct = Boolean(process.argv[1]) && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
} catch {
  direct = false; // argv[1] does not resolve: imported, not run
}
if (direct) {
  const [root, ...entries] = process.argv.slice(2);
  if (root === undefined || entries.length === 0) {
    console.error("Usage: node copy-closure.ts <root> <entry>...");
    process.exitCode = 2;
  } else {
    try {
      console.log(copyClosure(root, entries).join("\n"));
    } catch (e) {
      console.error((e as Error).message);
      process.exitCode = 2;
    }
  }
}
