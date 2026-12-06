// Seal-time check: for each packet row (main and Overflow), (1) every file path its
// `Stop rule:` names exists at the row's base (`git ls-tree`; a path with `new` and at most two words directly before it
// is one the row adds; a name with no `/`, a partial path whose first directory is not at the base, and a glob are not
// checked), (2) a row that names a send or kill path has at least two seats, and (3) a row whose only seat is grok names no path the
// personal-data guard refuses (asked of scripts/personal-data-guard.sh) and has a stop of 60 lines or fewer, and (4) a row of the host's first repo whose Stop rule says nothing calls its code yet names a `consumer <row id>` that is another row of the packet.
// A row is read in its repo's checkout at its base from the host file, and any repo the host file does not list in ~/code/<repo> at its default branch in config/projects.json. CLI: scripts/seal-row-paths.ts.
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { host } from "./host.ts";
import { field, parsePacket, parseSeats, rowRepo } from "../packet.ts";

export interface PathFinding { row: string; kind: "missing" | "seats" | "grok" | "consumer"; path: string; seats?: number; at?: string /* where a missing path's file name is on the base */ }

// Paths whose basename starts with one of the host's send or kill scripts; a test file does not match (`test-` first).
const SEND_KILL = host.sendScripts.length ? new RegExp(`^(${host.sendScripts.map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})`) : /(?!)/;

const GUARD = join(dirname(fileURLToPath(import.meta.url)), "../../personal-data-guard.sh");
const NO_CALLER = /no caller(?! (?:changed|moved)\b)|wired to no|nothing (?:uses|calls) it yet|a later row/i; // a Stop rule that says nothing calls its new code yet
const GROK_STOP_MAX = 60; // a stop over this many added lines gives grok a prompt over its 5,000-byte limit

/** `a/b.ts` in backticks (first word, no glob), with whether the word `new` (and at most two words) stands directly before it. */
export function namedPaths(stopRule: string): { path: string; isNew: boolean }[] {
  const out: { path: string; isNew: boolean }[] = [];
  for (const m of stopRule.matchAll(/`([^`\s]+)[^`]*`/g)) {
    if (!/^[\w.-]+(?:\/[\w.-]+)+\/?$/.test(m[1])) continue;
    const clause = stopRule.slice(Math.max(0, m.index - 80), m.index).split(/[;:]/).pop() ?? "";
    out.push({ path: m[1], isNew: /\bnew(?:\s+[\w-]+){0,2}\s*$/.test(clause) }); // `new` and at most two words stand directly before the path
  }
  return out;
}

// The one copy of stopRulePaths, imported by packet-lint.ts.
// A clause that says what the leg must not do (`do not edit README.md`), or a path it touches only if something
// else happens (`if the fix touches X the PR becomes L2: stop`), names a path the leg does not plan to change.
const NEGATION_RE = /\b(?:do not|does not|don't|never|no|not|nor|neither|without|except|if)\b/i;
const RUN_BEFORE_RE = /\b(?:run|runs|running)\s+$/i; // the run word stands directly before the path; a run word after it reads as an edit (fail closed, A devteam-1-2210)
const EDIT_RE = /\b(?:edit|change|adds|rewrite)\b/i;
const STOP_PATH_RE = /^[A-Za-z0-9_.@*-]+(?:\/[A-Za-z0-9_.@*-]+)*$/;

// The backticked file paths of a Stop rule that the leg may change: clauses split on `;`, a span after a
// negation or `if` word in its clause is skipped. A directory (trailing `/`) or a bare word is not a file path.
export function stopRulePaths(stop: string): string[] {
  const out: string[] = [];
  for (const clause of stop.split(";")) {
    for (const m of clause.matchAll(/`([^`]+)`/g)) {
      if (NEGATION_RE.test(clause.slice(0, m.index))) continue;
      const pre = clause.slice(clause.slice(0, m.index).lastIndexOf("`") + 1, m.index);
      if (RUN_BEFORE_RE.test(pre) && !EDIT_RE.test(pre)) continue; // a gate the row runs (run `scripts/scope-check.sh`), not a file it edits
      const tok = m[1].trim().replace(/^\.\//, "");
      if (!STOP_PATH_RE.test(tok) || tok.startsWith("-") || /^\.[A-Za-z0-9]+$/.test(tok)) continue; // a bare extension (`.sh`) is prose, not a path
      if (!tok.includes("/") && !/\.[A-Za-z0-9]+$/.test(tok)) continue;
      if (!out.includes(tok)) out.push(tok);
    }
  }
  return out;
}

function lsTree(cwd: string, ref: string, args: string[], flags: string[] = []): string {
  const r = spawnSync("git", ["ls-tree", ...flags, ref, "--", ...args], { cwd, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ls-tree ${ref} failed in ${cwd}: ${(r.stderr || r.error?.message || "").trim()}`);
  return r.stdout;
}

const PROJECTS = join(dirname(fileURLToPath(import.meta.url)), "../../../config/projects.json");
const HOME = Object.keys(host.repos)[0];

/** The host's first repo (or no repo) uses cwd; other checkouts and bases come from the host or config/projects.json. */
function baseOf(repo: string | null, cwd: string, overrides: Record<string, string>): [string, string] {
  if (repo === null || repo === HOME) return [cwd, `origin/${host.repos[HOME].base}`];
  if (Object.hasOwn(host.repos, repo)) {
    const settings = host.repos[repo];
    return [overrides[repo] ?? settings.local.replace(/^~/, homedir()), `origin/${settings.base}`];
  }
  const p = (JSON.parse(readFileSync(PROJECTS, "utf8")) as { repo: string; defaultBranch: string }[]).find((x) => x.repo === repo);
  if (!p) throw new Error(`row repo ${repo} is not in config/projects.json`);
  return [overrides[repo] ?? join(homedir(), "code", repo), `origin/${p.defaultBranch}`];
}

/** Findings for every row; throws when the packet or a base cannot be read. */
export function rowPaths(packetText: string, cwd: string, overrides: Record<string, string> = {}): PathFinding[] {
  const packet = parsePacket(packetText);
  const out: PathFinding[] = [];
  const ids = new Set([...packet.rows, ...packet.overflowRows].map((r) => r.id));
  for (const row of [...packet.rows, ...packet.overflowRows]) {
    const [dir, ref] = baseOf(rowRepo(row), cwd, overrides);
    const top = new Set(lsTree(dir, ref, []).split("\n").map((l) => l.split("\t")[1]));
    const paths = namedPaths(field(row.fields, "Stop rule") ?? "");
    for (const { path, isNew } of paths) {
      if (isNew || !top.has(path.split("/")[0]) || lsTree(dir, ref, [path]).trim() !== "") continue;
      const base = path.replace(/\/$/, "").split("/").pop() as string;
      const at = lsTree(dir, ref, [], ["-r", "--name-only"]).split("\n").find((f) => f.endsWith(`/${base}`));
      out.push({ row: row.id, kind: "missing", path, at });
    }
    const stopText = field(row.fields, "Stop rule") ?? "";
    const gap = NO_CALLER.exec(stopText)?.[0];
    const named = /\bconsumer `?([\w.-]+)/i.exec(stopText)?.[1];
    if (rowRepo(row) === HOME && gap && !(named && named !== row.id && ids.has(named))) out.push({ row: row.id, kind: "consumer", path: gap });
    const send = paths.find((p) => SEND_KILL.test(p.path.split("/").pop() ?? ""));
    const s = parseSeats(field(row.fields, "Seats") ?? "");
    const seats = s.count ?? s.seats.length;
    if (send && seats < 2) out.push({ row: row.id, kind: "seats", path: send.path, seats });
    if (s.seats.length === 1 && s.seats[0] === "grok") {
      const stop = Number(/\bstop (\d+)\b/i.exec(field(row.fields, "Stop rule") ?? "")?.[1] ?? 0);
      const guard = paths.length ? spawnSync("bash", [GUARD, "--paths", ...paths.map((p) => p.path)], { encoding: "utf8" }) : null;
      if (guard && guard.status !== 0 && guard.status !== 1) throw new Error(`personal-data-guard failed (exit ${guard.status}): ${guard.stderr.trim()}`);
      const refused = guard?.status === 1 ? /^personal-data-guard: (\S+) matched pattern/m.exec(guard.stderr)?.[1] : undefined;
      if (refused || stop > GROK_STOP_MAX) out.push({ row: row.id, kind: "grok", path: refused ?? `stop ${stop}` });
    }
  }
  return out;
}
