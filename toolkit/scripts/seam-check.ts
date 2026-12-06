#!/usr/bin/env node
// seam-check.ts: the seam check for a toolkit's files. Logic: scripts/lib/seam-check/seam-check.ts.
//   exit 0 = PASS (no hit), exit 1 = FAIL (each hit printed as file:line pattern-name, never the value), exit 2 = UNKNOWN
//   (a missing or unreadable allow-list, a missing or empty pattern or manifest file, an option with no or an empty argument,
//   an unreadable input, no input at all, bad usage: never coerced to pass).
// usage: seam-check.ts --allow FILE [--values FILE] [--globs FILE] [--manifest FILE] [--root DIR] [PATH...]
//   --allow     required: `<pattern name>TAB<path glob>TAB<reason>` per line (layer 1).
//   --values    layer 2: exact private values, one per line.  --globs  layer 2: personal-data globs, one per line.
//   --manifest  paths to scan, one per line, relative to --root (default: the current directory).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseAllow, parseList, scan, tally, type Input } from "./lib/seam-check/seam-check.ts";

//   --registered  the host's registered check `seam-check`: config/seam-check-allow.tsv and config/seam-check-manifest.txt under the repo root;
//                 SEAM_CHECK_ALLOW, SEAM_CHECK_MANIFEST and SEAM_CHECK_ROOT replace them (the self-test's fixtures).
const opt: Record<string, string> = {}, paths: string[] = [];
const argv = process.argv.slice(2), env = process.env, repo = join(import.meta.dirname, "..");
for (let i = 0; i < argv.length; i++) {
  if (argv[i] === "--registered") Object.assign(opt, { allow: env.SEAM_CHECK_ALLOW ?? join(repo, "config/seam-check-allow.tsv"), manifest: env.SEAM_CHECK_MANIFEST ?? join(repo, "config/seam-check-manifest.txt"), root: env.SEAM_CHECK_ROOT ?? repo });
  else if (argv[i].startsWith("--") && ["allow", "values", "globs", "manifest", "root"].includes(argv[i].slice(2))) {
    const name = argv[i], value = argv[++i];
    if (!value) { console.log(`seam-check: UNKNOWN: ${name} needs a non-empty argument`); process.exit(2); }
    opt[name.slice(2)] = value;
  }
  else if (argv[i].startsWith("--")) { console.log(`seam-check: UNKNOWN: unknown option ${argv[i]}`); process.exit(2); }
  else paths.push(argv[i]);
}
try {
  if (!opt.allow) throw new Error("--allow FILE is required");
  const root = opt.root ?? ".", read = (f: string) => readFileSync(f, "utf8");
  const allow = parseAllow(read(opt.allow));
  const values = opt.values !== undefined ?parseList(read(opt.values), "the private values file") : undefined;
  const globs = opt.globs !== undefined ?parseList(read(opt.globs), "the personal-data globs file") : undefined;
  const files = [...paths, ...(opt.manifest !== undefined ?parseList(read(opt.manifest), "the manifest") : [])].map((p) => p.replace(/^\.\//, ""));
  if (!files.length) throw new Error("no files to scan");
  const inputs: Input[] = files.map((path) => ({ path, text: read(join(root, path)) }));
  const hits = scan(inputs, { allow, values, globs });
  for (const h of hits) console.log(`${h.file}:${h.line} ${h.name}`);
  if (hits.length) console.log(`seam-check: FAIL: ${hits.length} hits (${tally(hits).join("; ")})`);
  else console.log(`seam-check: PASS: ${inputs.length} files scanned, no hit`);
  process.exit(hits.length ? 1 : 0);
} catch (err) {
  console.log(`seam-check: UNKNOWN: ${(err as Error).message}`);
  process.exit(2);
}
