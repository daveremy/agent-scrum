#!/usr/bin/env node
// test-team-clean-install.ts: the clean-install check (scripts/lib/clean-install.ts) on the real manifest and on a manifest missing one closure file.
// Scratch dirs only. Without a way to cut the network on the host the real manifest is UNKNOWN, never PASS: the test accepts that and asserts the runs themselves.
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { cleanInstall, tscPath } from "./lib/clean-install.ts";

const repo = join(import.meta.dirname, "..");
const real = join(repo, "config/seam-check-manifest.txt");
const scratch = mkdtempSync(join(tmpdir(), "clean-install-test."));
let failed = 0;
const check = (label: string, got: unknown, want: unknown): void => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) failed++;
  console.log(`${ok ? "ok  " : "FAIL"} - ${label}${ok ? "" : `: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`}`);
};
const missing = join(scratch, "missing.txt");
writeFileSync(missing, readFileSync(real, "utf8").split("\n").filter((l) => l !== "scripts/lib/teams/row-id.ts").join("\n"));
const cli = (env: Record<string, string>) => spawnSync(process.execPath, [join(repo, "scripts/clean-install-check.ts")], { env: { ...process.env, ...env }, encoding: "utf8" });
const haveTsc = existsSync(tscPath());
/** The real manifest's files copied to a scratch root with scripts/lib/teams/events.ts (it has imports) rewritten by `edit`. */
const fixture = (name: string, edit: (text: string) => string): string => {
  const root = join(scratch, name);
  for (const f of readFileSync(real, "utf8").split("\n").filter((l) => l.trim() !== "" && !l.startsWith("#"))) {
    mkdirSync(dirname(join(root, f)), { recursive: true });
    copyFileSync(join(repo, f), join(root, f));
  }
  const events = join(root, "scripts/lib/teams/events.ts");
  writeFileSync(events, edit(readFileSync(events, "utf8")));
  return root;
};

const ok = cleanInstall(repo, real);
check("the real manifest: both example runs pass, the points sum is 5", [ok.runsOk, ok.lines.some((l) => l.includes("points sum 5")), ok.lines.some((l) => l.includes("rows ex1a, ex2a"))], [true, true, true]);
check("the real manifest is PASS, or UNKNOWN naming the network or the tsc", ok.state === "pass" || (ok.state === "unknown" && ok.lines.some((l) => l.includes("network isolation unavailable") || l.includes("tsc not found"))), true);
if (haveTsc) {
  const broken = cleanInstall(fixture("broken", (t) => `${t}\nexport const broken: number = "text";\n`), real);
  check("a type error in a body after an import is FAIL and names tsc", [broken.state, broken.lines.some((l) => l.includes("FAIL: tsc ") && l.includes("events.ts"))], ["fail", true]);
  const early = cleanInstall(fixture("early", (t) => `type Early = string;\n${t}`), real);
  check("a type before the first import passes the type check", early.lines.some((l) => /tsc --noEmit ok on \d+ \.ts files/.test(l)), true);
} else console.log(`skip - the two tsc cases: no tsc at ${tscPath()} (set CLEAN_INSTALL_TSC)`);
const none = cli({ CLEAN_INSTALL_TSC: join(scratch, "no-tsc") });
check("no tsc is UNKNOWN: the CLI exits 2 and names the tsc path", [none.status, none.stdout.includes(`tsc not found at ${join(scratch, "no-tsc")}`)], [2, true]);
const killer = join(scratch, "killer/node_modules/.bin/tsc");
mkdirSync(dirname(killer), { recursive: true });
writeFileSync(killer, "#!/bin/sh\nkill -9 $$\n", { mode: 0o755 });
const killed = cli({ CLEAN_INSTALL_TSC: killer });
check("a tsc killed by a signal is UNKNOWN: the CLI exits 2 and prints no FAIL: tsc line", [killed.status, killed.stdout.includes("UNKNOWN: tsc did not finish"), killed.stdout.includes("FAIL: tsc")], [2, true, false]);
check("the AGENT_SCRUM_ names line is printed", ok.lines.some((l) => /^clean-install: AGENT_SCRUM_ names read: /.test(l)), true);
const bad = cleanInstall(repo, missing);
check("a manifest without row-id.ts is FAIL and names the file", [bad.state, bad.lines.some((l) => l.includes("outside the copied set: scripts/lib/teams/row-id.ts"))], ["fail", true]);
check("the CLI exits 1 on that manifest", cli({ CLEAN_INSTALL_MANIFEST: missing }).status, 1);
check("the CLI exits 2 when the temp folder is not writable", cli({ TMPDIR: join(scratch, "no-such-dir") }).status, 2);
rmSync(scratch, { recursive: true, force: true });
process.exitCode = failed > 0 ? 1 : haveTsc ? 0 : 2; // without a tsc the two type-check cases did not run: unknown
