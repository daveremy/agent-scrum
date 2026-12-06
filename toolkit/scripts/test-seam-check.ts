#!/usr/bin/env node
// test-seam-check.ts: scripts/lib/seam-check/seam-check.ts and scripts/seam-check.ts. Hermetic: made-up values in a temp dir, no network.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseAllow, parseList, scan, tally } from "./lib/seam-check/seam-check.ts";

let failed = 0;
const check = (cond: boolean, label: string, detail?: unknown): void => {
  if (!cond) failed++;
  console.log(`${cond ? "ok  " : "FAIL"} - ${label}${cond || detail === undefined ? "" : `: ${JSON.stringify(detail)}`}`);
};
const names = (text: string, allow = "", path = "a.ts") => scan([{ path, text }], { allow: parseAllow(allow) }).map((h) => h.name);

// Each shape fires on a made-up value and stays quiet on the near miss.
const cases: [string, string, string][] = [
  ["email-address", "mail someone@example.com now", "the @types/node package"],
  ["chat-id", 'chat_id: "1234567890"', "chat_id: 12345678 or 12345678901"],
  ["home-path", "cd /Users/someone/code", "cd /Users/<user>/code"],
  ["tailnet-suffix", "ssh box.tail1234.ts.net", "the tailnet name"],
  ["cuid-id", "id c1234567890abcdefghijklmn", "id cabcdefghijklmnopqrstuvwxy"],
  ["project-id", "repo acme/widgets 12345678", "id 12345678 alone"],
];
for (const [name, hit, miss] of cases) {
  check(names(hit).includes(name), `${name} fires on a made-up value`, names(hit));
  check(!names(miss).includes(name), `${name} stays quiet on a near miss`, names(miss));
}
check(names("repo acme/widgets 12345678").includes("project-id") && !names("acme/widgets 12345").includes("project-id"), "a namespace path needs a project id of at least six digits");

// Layer 2: exact values and the personal-data globs; the value never reaches the output.
const l2 = scan([{ path: "scripts/health-x.sh", text: "ok\nthe code word is zebra-lantern" }], { allow: [], values: ["zebra-lantern"], globs: ["scripts/health-*"] });
check(l2.map((h) => `${h.name}@${h.line}`).sort().join() === "personal-path@1,private-value@2", "a private value and a personal path are each a hit, with a line", l2);
check(!JSON.stringify(l2).includes("zebra"), "a hit carries no matched value", l2);
check(JSON.stringify(scan([{ path: "a.ts", text: "Zebra-Lantern" }], { allow: [], values: ["zebra-lantern"] })) === JSON.stringify([{ file: "a.ts", line: 1, name: "private-value" }]), "private values match case-insensitively and carry no value");

// The allow-list: per pattern and path glob, and a line with no reason is refused.
const allow = "home-path\tdocs/*\tteaching example of a path";
check(!names("/Users/someone/x", allow, "docs/a.md").includes("home-path") && names("/Users/someone/x", allow, "src/a.ts").includes("home-path"), "an allow entry covers its glob only");
check(names("/Users/someone/x and someone@example.com", allow, "docs/a.md").join() === "email-address", "an allow entry covers its own pattern only");
let refused = 0;
for (const bad of ["home-path\tdocs/*", "home-path\t\twhy", "no-such\tdocs/*\twhy"]) try { parseAllow(bad); } catch { refused++; }
check(refused === 3, "a missing reason, glob or a bad pattern name is refused", refused);
check(tally(scan([{ path: "a", text: "x@example.com\ny@example.com" }, { path: "b", text: "z@example.com" }], { allow: [] })).join() === "email-address: 3 in 2", "the dry count is hits in files");
let empty = false;
try { parseList("# only a comment\n\n", "x"); } catch { empty = true; }
check(empty, "an empty pattern list throws");

// The CLI: 0, 1 and 2, and a missing pattern file is 2, never 0.
const dir = mkdtempSync(join(tmpdir(), "seam-check-test-"));
try {
  mkdirSync(join(dir, "src"));
  writeFileSync(join(dir, "allow.tsv"), "# no entries\n");
  writeFileSync(join(dir, "src/clean.ts"), "export const x = 1;\n");
  writeFileSync(join(dir, "src/dirty.ts"), "// ask someone@example.com\n");
  writeFileSync(join(dir, "src/secret.ts"), "// the code word is Zebra-Lantern\n");
  writeFileSync(join(dir, "values.txt"), "zebra-lantern\n");
  const run = (...a: string[]) => spawnSync("node", [join(import.meta.dirname, "seam-check.ts"), "--root", dir, ...a], { encoding: "utf8" });
  const clean = run("--allow", join(dir, "allow.tsv"), "src/clean.ts"), dirty = run("--allow", join(dir, "allow.tsv"), "src/clean.ts", "src/dirty.ts");
  check(clean.status === 0 && clean.stdout.includes("PASS"), "a clean file exits 0", clean.stdout);
  check(dirty.status === 1 && dirty.stdout.includes("src/dirty.ts:1 email-address") && !dirty.stdout.includes("someone@"), "a dirty file exits 1 and prints file:line and the name only", dirty.stdout);
  const secret = run("--allow", join(dir, "allow.tsv"), "--values", join(dir, "values.txt"), "src/secret.ts");
  check(secret.status === 1 && secret.stdout.includes("src/secret.ts:1 private-value") && !secret.stdout.toLowerCase().includes("zebra-lantern"), "a private value exits 1 and prints file:line and the name only", secret.stdout);
  check(run("--allow", join(dir, "gone.tsv"), "src/clean.ts").status === 2, "a missing allow-list file exits 2");
  check(run("src/clean.ts").status === 2, "no --allow exits 2");
  check(run("--allow", join(dir, "allow.tsv")).status === 2, "no input files exits 2");
  check(run("--allow", join(dir, "allow.tsv"), "src/gone.ts").status === 2, "an unreadable input exits 2");
  check(run("--allow", join(dir, "allow.tsv"), "--values", join(dir, "gone.txt"), "src/clean.ts").status === 2, "a missing private values file exits 2");
  for (const opt of ["--values", "--globs", "--manifest", "--root", "--allow"]) {
    check(run("--allow", join(dir, "allow.tsv"), "src/clean.ts", opt, "").status === 2, `${opt} with an empty argument exits 2`);
    check(run("--allow", join(dir, "allow.tsv"), "src/clean.ts", opt).status === 2, `a trailing ${opt} with no argument exits 2`);
  }
} finally { rmSync(dir, { recursive: true, force: true }); }
process.exit(failed ? 1 : 0);
