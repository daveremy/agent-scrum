// clean-install.ts: does Agent Scrum's toolkit run in a folder that has never seen its host?
// Copies the files config/seam-check-manifest.txt names into an empty folder, runs a sprint lint and the points
// tally on an example sprint with an empty HOME, no AGENT_SCRUM_ variables, PATH reduced to node and no network. The pinned tsc
// type-checks every .ts file there against the staged package.json and tsconfig.json; without a tsc, or with a tsc that is killed or
// times out, the result is unknown. CLEAN_INSTALL_TSC must end in <x>/node_modules/.bin/tsc: <x>/node_modules is linked in beside the project.
// Thin CLI: scripts/clean-install-check.ts.
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir, userInfo } from "node:os";
import { dirname, join, resolve } from "node:path";
import { copyClosure } from "./teams/copy-closure.ts";

export interface Result { state: "pass" | "fail" | "unknown"; runsOk: boolean; lines: string[] }

export const PACKET = "logs/teams/ex/packets/s1/packet.md";
export const PACKET_TEXT = "# Packet s1: example\nTeam: ex · Sprint: s1 · Slot: 2026-01-05-09a (09:00–12:00 MST)\nStatus: ready\n\n" +
  "## Row ex1a — first example row (pts 2)\nSeats: one: reviewer\n\n## Row ex2a — second example row (pts 3)\nSeats: one: reviewer\n";
const APPROVED = [["ex1a", "1"], ["ex2a", "2"]].map(([row, pr]) => `2026-01-05T10:00:00Z\tmerged\texample/repo\t${pr}\t${row}\tdone\n`).join("");

/** The pinned tsc: $CLEAN_INSTALL_TSC, else the one scripts/install-agent-scrum-tsc.ts puts under the running user's home. */
export const tscPath = (): string => resolve(process.env.CLEAN_INSTALL_TSC ?? join(userInfo().homedir, ".cache/agent-scrum-tsc/node_modules/.bin/tsc"));

/** The argv prefix that cuts the network for a child, or null when this host cannot. Absolute paths: the child's PATH is reduced. */
function isolation(work: string, home: string): string[] | null {
  const tries = [["/usr/bin/unshare", "-rn"], ["/usr/bin/bwrap", "--unshare-net", "--ro-bind", "/", "/", "--dev", "/dev", "--bind", work, work, "--bind", home, home]];
  return tries.find((t) => spawnSync(t[0], [...t.slice(1), "true"], { stdio: "ignore" }).status === 0) ?? null;
}

export function cleanInstall(root: string, manifest: string): Result {
  const lines: string[] = [];
  const say = (s: string): number => lines.push(`clean-install: ${s}`);
  const files = readFileSync(manifest, "utf8").split("\n").filter((l) => l.trim() !== "" && !l.startsWith("#"));
  const outside = copyClosure(root, files.filter((f) => f.endsWith(".ts"))).filter((f) => !files.includes(f));
  for (const f of outside) say(`FAIL: an import resolves outside the copied set: ${f}`);
  const work = mkdtempSync(join(tmpdir(), "clean-install-work."));
  const home = mkdtempSync(join(tmpdir(), "clean-install-home."));
  try {
    for (const f of files) { mkdirSync(dirname(join(work, f)), { recursive: true }); copyFileSync(join(root, f), join(work, f)); }
    const bin = join(home, "bin");
    mkdirSync(bin);
    symlinkSync(process.execPath, join(bin, "node"));
    const node = join(bin, "node");
    const env = { HOME: home, PATH: bin, LANG: "C" }; // no AGENT_SCRUM_ variable, no inherited PATH
    const pkgDir = dirname(files.find((f) => f === "package.json" || f.endsWith("/package.json")) ?? "package.json"); // where the manifest puts the package files
    for (const f of ["package.json", "tsconfig.json"]) copyFileSync(join(root, pkgDir, f), join(work, f));
    const tsc = tscPath();
    let tscOk: boolean | null = null; // null: no tsc, so unknown
    if (existsSync(tsc)) {
      symlinkSync(dirname(dirname(tsc)), join(work, "node_modules")); // @types/node, found beside the project file
      const t = spawnSync(tsc, ["--noEmit", "-p", "tsconfig.json"], { cwd: work, env, encoding: "utf8", timeout: 180000 });
      tscOk = t.status === 0 ? true : t.error || t.status === null ? null : false; // killed, timed out or not run: no verdict
      const out = (t.stdout ?? "").split("\n").filter((x) => x.trim() !== "");
      if (tscOk === null) say(`UNKNOWN: tsc did not finish (${t.error?.message ?? `signal ${t.signal}`})`);
      else for (const l of out.length ? out.slice(0, 8) : (t.stderr ?? "").split("\n").filter((x) => x.trim() !== "").slice(0, 1)) say(`FAIL: tsc ${l}`);
      say(`copied ${files.length} files, tsc --noEmit ${tscOk ? "ok" : `exit ${t.status}`} on ${files.filter((f) => f.endsWith(".ts")).length} .ts files`);
    } else say(`copied ${files.length} files; tsc not found at ${tsc}: the type check is UNKNOWN (scripts/install-agent-scrum-tsc.ts, or set CLEAN_INSTALL_TSC)`);
    mkdirSync(dirname(join(work, PACKET)), { recursive: true });
    writeFileSync(join(work, PACKET), PACKET_TEXT);
    writeFileSync(join(dirname(join(work, PACKET)), "approved.tsv"), APPROVED);
    const iso = isolation(work, home);
    const run = (args: string[]) => spawnSync(iso ? iso[0] : node, [...(iso ? iso.slice(1) : []), ...(iso ? [node] : []), ...args], { cwd: work, env, encoding: "utf8" });
    const lint = run(["scripts/packet-lint.ts", "--parse", PACKET]);
    const rows = lint.stdout.split("\n").filter((l) => l.startsWith("row\t")).map((l) => l.split("\t")[1]);
    const lintOk = lint.status === 0 && rows.join(",") === "ex1a,ex2a";
    say(lintOk ? `packet-lint --parse ok: rows ${rows.join(", ")}` : `FAIL: packet-lint --parse exit ${lint.status}, rows [${rows}]: ${lint.stderr.trim().split("\n")[0]}`);
    const tally = run(["scripts/team-points.ts", "--team-dir", "logs/teams/ex", "--packet", "s1"]);
    const tallyOk = tally.status === 0 && /^points: 5 /.test(tally.stdout);
    say(tallyOk ? "team-points ok: points sum 5 (2 + 3)" : `FAIL: team-points exit ${tally.status}: ${(tally.stderr || tally.stdout).trim().split("\n")[0]}`);
    const names = new Set(files.flatMap((f) => readFileSync(join(work, f), "utf8").match(/\bAGENT_SCRUM_[A-Z0-9_]+/g) ?? []));
    say(`AGENT_SCRUM_ names read: ${names.size ? [...names].sort().join(" ") : "none"}`);
    const runsOk = lintOk && tallyOk && tscOk !== false;
    say(iso ? `network cut with ${iso[0]}` : "network isolation unavailable (no unshare -rn, no bwrap): the network part is UNKNOWN");
    const state = !runsOk || outside.length ? "fail" : iso && tscOk ? "pass" : "unknown";
    say(state.toUpperCase());
    return { state, runsOk, lines };
  } finally {
    rmSync(work, { recursive: true, force: true });
    rmSync(home, { recursive: true, force: true });
  }
}
