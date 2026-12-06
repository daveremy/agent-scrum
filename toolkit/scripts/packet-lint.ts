#!/usr/bin/env node
// packet-lint.ts — is a team sprint packet "ready"? (slice 1b.1, plan §2.3, R35)
// Node 22.23 (types stripped natively). Zero dependencies, no network.
//
// Usage:
//   node scripts/packet-lint.ts --seal  <packet.md> --velocity <n>   the owner, sealing or reassigning
//   node scripts/packet-lint.ts --start <packet.md> --velocity <n>   the scrum master, at its slot boundary
//   node scripts/packet-lint.ts --parse <packet.md>                  tab-separated parse (team-carryover.sh,
//                                                                    scope-lease.sh, team-merge.sh; format at parseCli)
// Exit (CLAUDE.md check contract): 0 = every item holds; 1 = at least one FAIL; 2 = UNKNOWN (an
// input could not be read: the packet, a brief, the lease store, a lease file, flags.tsv, the
// allocation file, or no --velocity). A FAIL outranks an UNKNOWN: a packet with a definite failure
// is not ready whatever else could not be read. Every finding is one stdout line:
//   FAIL item <n> [row <id>]: <reason>      FAIL format [row <id>]: <reason>      UNKNOWN item <n>: <reason>
// and the last line is `packet-lint: PASS|FAIL|UNKNOWN <mode> <path>`.
//
// Layout the lint reads (plan §2.1). Every path is derived from the packet's own path, so a
// fixture tree under a scratch dir is hermetic:
//   <teams>/<team>/packets/<key>/packet.md   this packet (dir names must equal Team: and Sprint:)
//   <teams>/<team>/packets/<key>/<row>.md    each row's brief (`Brief:`)
//   <teams>/<team>/flags.tsv                 sprint flags (key in column 1; tab-separated, 6 or 7 columns; optional)
//   <teams>/*/packets/*/packet.md            other packets (item 12: one sealed packet per slot)
//   <teams>/allocations/<slot-key>.tsv       the slot allocation file (6.3; `<team>\t<packet-key>…`)
//   $HOME/<state dir>/scope-leases/<scope-id>  leases (plan §4.5; first line `team=… scope=… expires=…`)
//
// Scope validity and overlap are never decided here: item 12 calls scope_valid and scope_overlap
// in scripts/lib/scope.sh (the rule scope-lease.sh and scope-check.sh use). `Scopes:` entries are
// split as scope-lease.sh reads them (trailing `(…)` stripped; comma plus whitespace, or whitespace).
//
// --velocity: item 11 compares committed points with the team's velocity. session-plan.ts's
// readVelocityFromReadme() is not exported (session-plan.ts runs its main on import), so the
// caller passes the number it shows (ruling 8). Without it item 11 is UNKNOWN.
//
// Modes (R35): --seal refuses a packet whose slot already has an allocation file (no packet is
// newly assigned after its slot's budget is computed); --start accepts the packet the allocation
// file names for this team and skips that rule. With no allocation file both modes pass the rule
// (slice 6 writes the file; until then it never exists).
//
// Each check, its literals and its break are listed in docs/teams/packet-format.md; the fixtures
// are scripts/test-packet-lint.sh.

import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import {
  type Packet, type Row, type Slot,
  ENGINE_TOKENS, RULING_ID_RE, ScopeLib, CLASS_REPO,
  engineToken, field, fieldsNamed, isoInstantMs, parseLeaseLine, parsePacket, parseSeats, parseSlot,
  parseAssigned, isNlRow, isReadRow, rowRepo, splitScopes, mergeOwnerProblem, registryNote,
} from "./lib/packet.ts";
import { type Project, byRepo, labelPrefix, loadProjects } from "./lib/teams/project-registry.ts";
import { isRowId } from "./lib/teams/row-id.ts";
import { finishStopFindings, engineRouteFindings, mergedBefore, pullsLine, ruledPulls, unknownSeatFindings } from "./lib/teams/packet-checks.ts";
import { stopRulePaths } from "./lib/teams/row-paths.ts";
import { perFrameCli, perFramePhrase, perFrameProblem } from "./lib/teams/per-frame.ts";
import { isTeamInstance, roles, teamInstanceHint } from "./lib/teams/roles.ts";
import { host } from "./lib/teams/host.ts";
import { DEFAULT_STATE_DIR } from "./lib/teams/legacy-env.ts";
import { sealSeatFindings } from "./lib/teams/seat-availability.ts";

// The scope grammar and overlap rule (one rule, one place; shared with scope-lease.sh, scope-check.sh).
const SCOPE_LIB = join(import.meta.dirname, "lib", "scope.sh");
// The merge-time classifier (item 7b reads its class list through --check-globs; the globs live there only).
const MERGE_CLASS_SH = join(import.meta.dirname, "merge-class.sh");
const HOME_REPO = Object.keys(host.repos)[0]; // the host's first repo: its rows are the home repo's

// ---- Literals the lint checks (docs/teams/packet-format.md copies these) ----
// Nothing here is exported: this file runs main() when loaded, so it is a script, not a module.
// Shared parsing lives in lib/packet.ts, which has no side effects on import.
const LIT_PLAN_THREAD = "do not read the plan thread"; // item 2, brief, case-insensitive
const LIT_ROUTE_LINES = ["## Route: ", "## Workflow: ", "## Route-id: "]; // item 4, brief
const LIT_POST_DEPLOY =
  "after merge, nl-post-deploy-read.ts fails → logs/nl-halt stays (read-failed), doorbell, stop NL rows"; // item 8, Stop rule
const LIT_R29 =
  "does this diff add billing, credit, auth, schema or production-config behaviour outside the N2 list?"; // item 8, brief
const LIT_SCOPE_STEP = "scope-check.sh --scope"; // item 12, brief
const LIT_READY_PARTS = ["log:", "last 3 comments:", "fourth read:"]; // item 1, plus `open PRs:` or `open MRs:`
const FORBIDDEN_END_STATES = [`for ${host.approver.toLowerCase()}`, `${host.approver.toLowerCase()} reviews`, "ready for review"]; // item 9, row text
const QUOTED_FIELDS = ["Ready", host.approver]; // item 9: field values not scanned (they quote other people)
const FLAG_KEY_RE = /^s-[a-z0-9]+-[a-z0-9-]+$/; // item 10
const ALLOWED_PTS = [1, 2, 3, 5, 8]; // item 6 (a 13 is split before it gets a slot)
const ROW_CLASSES = ["L1", "L2", "L3", "F1", "F2", "N1", "N2", "NF", "C1", "C2", "D"]; // item 7
const NOT_TEAM_CLASSES = ["L2", "L3", "F2", "C1", "C2"]; // item 9
const UF_PREFIXES = [
  "apps/web/app/", "apps/web/components/", "apps/web/content/", "apps/web/contexts/", "apps/web/hooks/",
  "apps/web/lib/", "apps/web/public/", "apps/web/resources/", "packages/i18n/", "packages/llm/src/",
  "packages/core/src/coaches/",
]; // item 10 (plan §1.3 UF globs)
const READY_WINDOW_MS = 12 * 3600 * 1000; // item 1
const REQUIRED_HEADER = ["Team", "Sprint", "Slot", "Boundary", "Status", "Sealed", "Scopes", "Assigned", "Committed"];
const SINGLE_ROW_FIELDS = [
  "Ready", "Precondition", "Class", "Merge", "Done", host.approver, "Flag", "Class-allow", "N2-paths", "N2-head",
  "N2-scope", "Seats", "Engine", "Route", "Brief", "Open questions", "Stop rule", "Resume",
];

type Mode = "seal" | "start";
interface Finding { kind: "FAIL" | "UNKNOWN"; item: string; row?: string; msg: string }

class Lint {
  findings: Finding[] = [];
  fail(item: number | "format", msg: string, row?: string): void {
    this.findings.push({ kind: "FAIL", item: String(item), row, msg });
  }
  unknown(item: number | "format", msg: string, row?: string): void {
    this.findings.push({ kind: "UNKNOWN", item: String(item), row, msg });
  }
}

// Read a file: string, null when it does not exist, or throws an UNKNOWN-worthy error message.
function readMaybe(path: string): string | null {
  try {
    return readFileSync(path, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw new Error(`cannot read ${path}: ${(e as Error).message}`);
  }
}

function classOf(row: Row): string {
  return (field(row.fields, "Class") ?? "").trim().split(/\s+/)[0] ?? "";
}

function quoted(value: string): boolean {
  return /"[^"]+"|“[^”]+”/.test(value);
}

function ufPathsIn(text: string): string[] {
  const out: string[] = [];
  const re = /[A-Za-z0-9_.@()[\]{}*-]+(?:\/[A-Za-z0-9_.@()[\]{}*-]*)+/g;
  for (const m of text.matchAll(re)) {
    const p = m[0].replace(/^\.\//, "");
    const withSlash = p.endsWith("/") ? p : `${p}/`;
    const hit = UF_PREFIXES.some((u) => p.startsWith(u) || withSlash === u);
    const excluded = p.startsWith("apps/web/components/admin/") || p.includes("__tests__/") || p.endsWith(".test.ts");
    if (hit && !excluded && !out.includes(p)) out.push(p);
  }
  return out;
}

// flags.tsv is read on a single tab (X3), the same reading team-carryover.sh applies: a data row
// has 6 or 7 tab-separated columns (key issue created approver-on everyone-on cleanup-due [removed]);
// any other count (spaces typed for tabs, a missing column, an extra tab) throws, so the caller
// reports UNKNOWN, never a key list read from a row it cannot place. Blank lines, lines starting
// `#` and the header (column 1 is `key`) are skipped.
function readFlagKeys(path: string): Set<string> | null {
  const text = readMaybe(path);
  if (text === null) return null;
  const keys = new Set<string>();
  const lines = text.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].replace(/\r$/, "");
    if (/^[ \t]*$/.test(line) || /^[ \t]*#/.test(line)) continue;
    const cols = line.split("\t");
    if (cols[0] === "key") continue;
    if (cols.length !== 6 && cols.length !== 7) {
      throw new Error(`${path}: line ${i + 1} has ${cols.length} tab-separated columns (a flags.tsv row has 6 or 7)`);
    }
    keys.add(cols[0]);
  }
  return keys;
}

interface Ctx {
  mode: Mode;
  path: string;
  packetDir: string;
  teamsRoot: string;
  packet: Packet;
  team: string | null;
  slot: Slot | null;
  scopes: string[]; // the packet's valid Scopes: entries (whole repos in phase 1)
  lib: ScopeLib;
  velocity: number | null;
  // row id → brief text; null = the file does not exist (format FAIL); undefined = unreadable
  // (already an UNKNOWN) or no Brief: line. Every brief check skips a row whose brief is not text.
  briefs: Map<string, string | null | undefined>;
  flagKeys: Set<string> | null;
  flagsUnreadable: string | null;
  projects: Project[] | null;
  projectsError: string | null;
  mc: MergeClassReader;
}

// Row ids. --seal refuses an id that ROW_ID refuses: the event log applies the same rule at
// sprint.start, and a packet sealed with gs703E could not start (rows[].id was refused, so no row.stage
// event was accepted either). --start never runs this check: a packet sealed before it keeps starting.
// The rule is imported from scripts/lib/teams/row-id.ts, never copied here. The Overflow
// rows are checked too: sprint.start lists them (overflow: true) and a pulled-up one gets row.pull events.
function checkRowIds(c: Ctx, L: Lint): void {
  if (c.mode !== "seal") return;
  for (const row of [...c.packet.rows, ...c.packet.overflowRows]) {
    const id: unknown = row.id;
    if (!isRowId(id)) {
      L.fail("format", `row id "${row.id}" fails ROW_ID in scripts/lib/teams/row-id.ts (the part after the issue number is lowercase letters, as in gs703e), so sprint.start would refuse this packet`, row.id);
    }
  }
}

// --seal refuses a `Title:` header line that parseTitle (scripts/lib/teams/packet.ts) drops
// (not two to five words, or a control character), so the board never falls back to the long name
// silently. The rule is repeated here, not imported, so the copies of this file in the team-merge
// fixture trees need no extra module. --parse and --start never run it, like checkRowIds.
function checkTitle(c: Ctx, L: Lint): void {
  if (c.mode !== "seal") return;
  const text = readFileSync(c.path, "utf8");
  const t = text.split(/^## /m)[0].match(/^Title:[ \t]*(.*)$/m)?.[1]?.trim();
  const words = (t ?? "").split(/\s+/).length;
  if (t === undefined || (t && !/[\x00-\x1f\x7f]/.test(t) && words >= 2 && words <= 5)) return;
  L.fail("format", `Title: "${t}" is not two to five words (parseTitle in scripts/lib/teams/packet.ts drops it)`);
}

// the optional `WIP:` row line names the row's kind for the WIP cap. It is no ROW_KEYS
// field, so it is read from the row's lines; a row without it passes.
const WIP_KINDS = ["story", "merge", "ci-config", "plan"];
function checkWip(c: Ctx, L: Lint): void {
  for (const row of [...c.packet.rows, ...c.packet.overflowRows]) {
    for (const piece of row.lines.flatMap((l) => l.text.split(" · "))) {
      const m = /^WIP:(.*)$/.exec(piece.trim());
      if (m !== null && !WIP_KINDS.includes(m[1].trim())) {
        L.fail("format", `WIP: "${m[1].trim()}" is not one of ${WIP_KINDS.join(", ")}`, row.id);
      }
    }
  }
}

function checkHeader(c: Ctx, L: Lint): void {
  const p = c.packet;
  for (const prob of p.problems) L.fail("format", prob);
  for (const k of REQUIRED_HEADER) {
    const n = fieldsNamed(p.header, k).length;
    if (n === 0) L.fail("format", `header has no ${k}: line`);
    if (n > 1) L.fail("format", `header has ${n} ${k}: lines`);
  }
  const status = field(p.header, "Status");
  if (status !== null && status.trim() !== "ready") L.fail("format", `Status: "${status}" — a sealed packet says Status: ready`);
  const sprint = field(p.header, "Sprint");
  if (sprint !== null && p.titleKey !== null && sprint.trim() !== p.titleKey) {
    L.fail("format", `title key ${p.titleKey} differs from Sprint: ${sprint}`);
  }
  if (c.team !== null && !isTeamInstance(c.team)) L.fail("format", `Team: "${c.team}" is not ${teamInstanceHint()}`);
  const teamDir = basename(dirname(dirname(c.packetDir)));
  const packetsDir = basename(dirname(c.packetDir));
  if (packetsDir !== "packets" || (c.team !== null && teamDir !== c.team) || (sprint !== null && basename(c.packetDir) !== sprint.trim())) {
    L.fail("format", `packet is not at logs/teams/<Team>/packets/<Sprint>/packet.md (found ${c.path})`);
  }
  const slotV = field(p.header, "Slot");
  if (slotV !== null) {
    const s = parseSlot(slotV);
    if (typeof s === "string") L.fail("format", s);
  }
  const boundary = field(p.header, "Boundary");
  if (boundary !== null && c.slot !== null) {
    const b = isoInstantMs(boundary.trim());
    if (b === null) L.fail("format", `Boundary: "${boundary}" is not an ISO-8601 instant (YYYY-MM-DDTHH:MM[:SS]<Z|±HH:MM>)`);
    else if (b !== c.slot.endMs) L.fail("format", `Boundary: ${boundary} is not the end of Slot: ${c.slot.key}`);
  }
  if (p.rows.length === 0) L.fail("format", "packet has no `## Row` sections");
  for (const row of p.rows) {
    for (const k of SINGLE_ROW_FIELDS) {
      const n = fieldsNamed(row.fields, k).length;
      if (n > 1) L.fail("format", `${n} ${k}: lines`, row.id);
    }
    for (const k of ["Precondition", "Brief"]) {
      if (field(row.fields, k) === null) L.fail("format", `no ${k}: line`, row.id);
    }
    const brief = field(row.fields, "Brief");
    if (brief !== null && brief.trim() !== `${row.id}.md`) L.fail("format", `Brief: "${brief}" is not ${row.id}.md`, row.id);
    if (brief !== null && c.briefs.get(row.id) === null) L.fail("format", `brief ${brief.trim()} does not exist in the packet dir`, row.id);
  }
}

// 1. Three reads plus the fourth, within 12 hours of the slot start.
function item1(c: Ctx, L: Lint, row: Row): void {
  const v = field(row.fields, "Ready");
  if (v === null) return L.fail(1, "no Ready: line", row.id);
  const m = /^reads (\S+)/.exec(v);
  const ts = m ? Date.parse(m[1]) : NaN;
  if (!Number.isFinite(ts)) return L.fail(1, `Ready: does not start with "reads <ISO time>"`, row.id);
  const lower = v.toLowerCase();
  const missing = LIT_READY_PARTS.filter((p) => !lower.includes(p));
  if (!lower.includes("open prs:") && !lower.includes("open mrs:")) missing.push("open PRs:|open MRs:");
  if (missing.length) L.fail(1, `Ready: lacks ${missing.join(", ")}`, row.id);
  if (c.slot !== null && Math.abs(c.slot.startMs - ts) > READY_WINDOW_MS) {
    L.fail(1, `Ready: reads ${m![1]} is more than 12 h from the slot start`, row.id);
  }
}

// 2. Spec or plan excerpt inlined, with "do not read the plan thread".
function item2(c: Ctx, L: Lint, row: Row): void {
  const b = c.briefs.get(row.id);
  if (b == null) return;
  if (!b.toLowerCase().includes(LIT_PLAN_THREAD)) L.fail(2, `brief lacks "${LIT_PLAN_THREAD}"`, row.id);
}

// 3. Seats named, in order; a seat is never the implementing engine (ruling 9); NL rows name two.
function item3(c: Ctx, L: Lint, row: Row): void {
  const sv = field(row.fields, "Seats");
  if (sv === null && isReadRow(row)) return; // only a read row with no Seats: line is exempt
  const ev = field(row.fields, "Engine");
  if (sv === null) L.fail(3, "no Seats: line", row.id);
  if (ev === null) L.fail(3, "no Engine: line", row.id);
  if (sv === null || ev === null) return;
  // cloud-leg.ts launches only cloud-<row>.md; --seal wants it for an Engine "<model>, cloud session" (a hub row's reason may say "a cloud session cannot").
  if (c.mode === "seal" && /^[^,]*,\s*cloud session/i.test(ev) && !existsSync(join(c.packetDir, `cloud-${row.id}.md`))) {
    L.fail(3, `Engine: says cloud session but cloud-${row.id}.md is not beside packet.md (cloud-leg.ts launches only cloud-<row>.md)`, row.id);
  }
  const eng = engineToken(ev);
  if (!(ENGINE_TOKENS as readonly string[]).includes(eng)) {
    L.fail(3, `Engine: model token "${eng}" is not one of ${ENGINE_TOKENS.join(", ")}`, row.id);
  }
  const { seats, count } = parseSeats(sv);
  if (seats.length === 0) return L.fail(3, "Seats: names no seat", row.id);
  for (const msg of unknownSeatFindings(seats)) L.fail(3, msg, row.id);
  // Unknown seats are refused once, above, against KNOWN_SEATS (engines plus the review-only argon and codex).
  for (const s of seats) if (s === eng) L.fail(3, `seat "${s}" is the implementing engine (Engine: ${ev})`, row.id);
  if (new Set(seats).size !== seats.length) L.fail(3, `Seats: names a seat twice (${seats.join(", ")})`, row.id);
  if (count !== null && count !== seats.length) L.fail(3, `Seats: says ${count} but names ${seats.length}`, row.id);
  if (isNlRow(row) && seats.length !== 2) L.fail(3, `an NL row names two seats; Seats: names ${seats.length}`, row.id);
  if (c.mode === "seal") for (const f of sealSeatFindings(seats, eng)) L[f.kind](3, f.msg, row.id); // a sealed seat can run
}

// 4. Route lines pasted: the brief has `## Route:`, `## Workflow:`, `## Route-id: <12-hex>`.
function item4(c: Ctx, L: Lint, row: Row): void {
  const r = field(row.fields, "Route");
  if (r === null || r.trim() === "") L.fail(4, "no Route: line", row.id);
  const b = c.briefs.get(row.id);
  if (b == null) return;
  const lines = b.split("\n"); for (const m of engineRouteFindings(field(row.fields, "Engine"), b)) L.fail(4, m, row.id);
  for (const lit of LIT_ROUTE_LINES) {
    const hit = lines.find((l) => l.startsWith(lit) && l.slice(lit.length).trim() !== "");
    if (!hit) L.fail(4, `brief has no "${lit.trim()}" line`, row.id);
    else if (lit === "## Route-id: " && !/^## Route-id: [0-9a-f]{12}\s*$/.test(hit)) {
      L.fail(4, `brief's Route-id is not 12 hex: "${hit}"`, row.id);
    }
  }
}

// 5. Open questions ruled, each with a ruling id.
function item5(c: Ctx, L: Lint, row: Row): void {
  const v = field(row.fields, "Open questions");
  if (v === null) return L.fail(5, "no Open questions: line", row.id);
  if (v.trim() === "none") return;
  for (const q of v.split(";").map((s) => s.trim()).filter((s) => s)) {
    if (!RULING_ID_RE.test(q)) L.fail(5, `open question without a ruling id: "${q}"`, row.id);
  }
}

// 6. Points from the label: `(pts N)`, N in 1, 2, 3, 5, 8.
function item6(c: Ctx, L: Lint, row: Row): void {
  if (row.pts === null) return L.fail(6, "row heading does not end with (pts <n>)", row.id);
  if (!ALLOWED_PTS.includes(row.pts)) L.fail(6, `pts ${row.pts} is not one of ${ALLOWED_PTS.join(", ")}`, row.id);
}

// 7. Class and merge owner: a known class, `Merge:` the packet's team instance, or the owner on a merge=owner
//    repo only, the class's repo (L1 also accepts active registry repos without a dedicated class pair),
//    the label in the registry forge's form; `Class-allow:` cites a ruling id. Unreadable registry checks are UNKNOWN.
function item7(c: Ctx, L: Lint, row: Row): void {
  const cv = field(row.fields, "Class");
  const mv = field(row.fields, "Merge");
  if (cv === null) L.fail(7, "no Class: line", row.id);
  if (mv === null) L.fail(7, "no Merge: line", row.id);
  if (cv === null || mv === null) return;
  const cls = classOf(row), owner = roles.owner;
  if (!ROW_CLASSES.includes(cls)) return L.fail(7, `Class: "${cv}" is not one of ${ROW_CLASSES.join(", ")}`, row.id);
  const m = /^(?:([A-Z][A-Z0-9]?)\s+)?(\S+)(?:\s*\(label (\S+)\))?\s*$/.exec(mv.trim()) ?? new RegExp(`^(?:([A-Z][A-Z0-9]?)\\s+)?(${owner})(?:\\s*\\(.*\\))?\\s*$`).exec(mv.trim());
  if (!m) return L.fail(7, `Merge: "${mv}" is not "[<class>] <instance> [(label <label>)]" or "${owner} [(<text>)]"`, row.id);
  const [, mcls, inst, label] = m;
  if (mcls !== undefined && mcls !== cls) L.fail(7, `Merge: class ${mcls} differs from Class: ${cls}`, row.id);
  if (!isTeamInstance(inst) && inst !== owner) L.fail(7, `Merge: owner "${inst}" is not an instance ${teamInstanceHint()} or ${owner}`, row.id);
  else if (inst !== owner && c.team !== null && inst !== c.team) L.fail(7, `Merge: owner ${inst} is not this packet's team ${c.team}`, row.id);
  const repo = rowRepo(row), project = c.projects !== null && repo !== null ? byRepo(c.projects, repo) : undefined;
  const ownerProblem = mergeOwnerProblem([row.heading, ...row.lines.map((l) => l.text)].join("\n"), inst, project, { preamble: c.packet.preamble, rowId: row.id }, perFramePhrase(row) !== undefined);
  const frameProblem = c.mode === "seal" ? perFrameProblem(row, inst) : null;
  if (frameProblem) L.fail(7, frameProblem, row.id);
  if (ownerProblem && inst === owner && c.projects === null) L.unknown(7, c.projectsError!, row.id); else if (ownerProblem) L.fail(7, ownerProblem, row.id);
  let registryUnknown = inst === owner && c.projects === null; // the registry could not be read: one UNKNOWN per row, not one per check
  if (cls === "L1" && repo !== null && repo !== HOME_REPO) {
    if (c.projects === null) {
      L.unknown(7, c.projectsError!, row.id);
      registryUnknown = true;
    } else if (project?.status !== "active" || Object.values(CLASS_REPO).includes(repo)) {
      L.fail(7, `Class: L1 is valid in ${HOME_REPO} or an active repo with no class pair of its own; Scope: names ${repo}`, row.id);
    }
  } else if (CLASS_REPO[cls] !== undefined && repo !== null && CLASS_REPO[cls] !== repo) {
    L.fail(7, `Class: ${cls} is a ${CLASS_REPO[cls]} class but Scope: names ${repo}`, row.id);
  }
  if (label !== undefined && repo !== null) {
    if (c.projects === null) {
      if (!registryUnknown) L.unknown(7, c.projectsError!, row.id);
    } else if (project !== undefined) {
      const want = labelPrefix(project) + inst;
      if (label !== want) L.fail(7, `Merge: label ${label} should be ${want}`, row.id);
    }
  }
  const allow = field(row.fields, "Class-allow");
  if (allow !== null) {
    const am = /^(\S+)\s+\S+/.exec(allow.trim());
    if (!am || !RULING_ID_RE.test(am[1])) L.fail(7, `Class-allow: "${allow}" is not "<ruling-id> <path glob>"`, row.id);
  }
}

// ---- 7b. Class against merge-class ----
// merge-class.sh classifies a PR's diff, and a packet has no PR yet. Its `--check-globs <repo> <tree>`
// prints `unmatched <class> <glob>` for every row of the class list that matches no path of the tree,
// so the rows a path matches are the repo's rows minus the unmatched ones for a one-path tree. The
// baseline run (a decoy path that matches nothing) lists the repo's rows; that assumes the class list has no
// catch-all row (a row that matched the decoy would be missing from the baseline and could never be seen as a
// match; a run whose baseline lists nothing is UNKNOWN). The globs are never read or
// matched here. A bare file name or a wildcard in a Stop rule is resolved against the lint's own
// repo with `git ls-files` (git's own `:(glob)` pathspec) and every match is classified. Strictness (merge-class.sh header, ruling 6): L1 < L2 < L3 for the host's own rows;
// the other class names in config/merge-classes.tsv belong to other repos' rows and rank 0 here.
const MC_RANK: Record<string, number> = {
  L2: 2, "L2-hunk": 2, L3: 3, N2: 0, "N2-hunk": 0, "N2-import": 0, "not-N2": 0, UF: 0, test: 0,
};
const ROW_RANK: Record<string, number> = { L1: 1, L2: 2 }; // L3 is the top: nothing to check
const MC_EXPAND_MAX = 25;
const MC_DECOY = "packet-lint-decoy/matches-no-row";
const MC_UNMATCHED_RE = /^unmatched (\S+) (.+)$/;

interface McHit { rank: number; rows: string[] } // rows: "<class> <glob>" of every matched row above rank 0

class MergeClassReader {
  private dir: string | null = null;
  private baseline: Set<string> | null = null;
  private cache = new Map<string, McHit>();
  private repo: string;
  constructor(repo: string) {
    this.repo = repo;
  }

  // The unmatched rows for a tree of these paths, or throws with merge-class's own reason.
  private run(paths: string[]): { status: number; unmatched: string[]; stdout: string } {
    this.dir ??= mkdtempSync(join(tmpdir(), "packet-lint-mc."));
    const tree = join(this.dir, "tree");
    writeFileSync(tree, paths.join("\n") + "\n");
    const r = spawnSync("bash", [MERGE_CLASS_SH, "--check-globs", this.repo, tree], { encoding: "utf8", timeout: 60000 });
    if (r.error) throw new Error(`merge-class.sh could not run: ${r.error.message}`);
    if (r.status !== 0 && r.status !== 1) {
      const why = (r.stderr || "").trim().split("\n")[0] || `exit ${r.status}`;
      throw new Error(`merge-class.sh --check-globs ${this.repo} gave no answer: ${why}`);
    }
    const unmatched: string[] = [];
    for (const line of r.stdout.split("\n")) {
      const m = MC_UNMATCHED_RE.exec(line);
      if (m) unmatched.push(`${m[1]} ${m[2]}`);
    }
    // Exit 1 must come with a row it names, exit 0 with its all-matched line: anything else is not a verdict.
    if (r.status === 1 && unmatched.length === 0) throw new Error("merge-class.sh --check-globs exited 1 and named no row");
    if (r.status === 0 && !r.stdout.includes("merge-class: all globs of")) throw new Error("merge-class.sh --check-globs exited 0 without its all-matched line");
    return { status: r.status, unmatched, stdout: r.stdout };
  }

  // What merge-class reads this path as; throws when merge-class cannot answer.
  hit(path: string): McHit {
    const cached = this.cache.get(path);
    if (cached !== undefined) return cached;
    if (this.baseline === null) {
      const b = this.run([MC_DECOY]);
      // A decoy that matches every row, or no rows at all, means this reader could not tell a match from a miss.
      if (b.unmatched.length === 0) throw new Error(`merge-class.sh lists no row for ${this.repo} that a non-path leaves unmatched`);
      this.baseline = new Set(b.unmatched);
    }
    const r = this.run([path]);
    const miss = new Set(r.unmatched);
    for (const u of miss) {
      if (!this.baseline.has(u)) throw new Error(`merge-class.sh named a row the baseline did not list: ${u}`);
    }
    let rank = 0;
    const rows: string[] = [];
    for (const row of this.baseline) {
      if (miss.has(row)) continue;
      const cls = row.split(" ")[0];
      const k = MC_RANK[cls];
      if (k === undefined) throw new Error(`merge-class.sh row class "${cls}" is not one this lint can rank`);
      if (k > 0) rows.push(row);
      rank = Math.max(rank, k);
    }
    const h = { rank, rows };
    this.cache.set(path, h);
    return h;
  }

  // The tracked files a Stop-rule token names. A token with a directory and no wildcard is the path itself (it may be
  // a file the leg creates). A bare file name matches at any depth, a wildcard token by git's glob pathspec; a token
  // that resolves to nothing, or to more than MC_EXPAND_MAX files, throws (UNKNOWN: merge-class was never asked).
  expand(tok: string): string[] {
    const wild = tok.includes("*");
    if (!wild && tok.includes("/")) return [tok];
    const spec = `:(glob)${tok.includes("/") ? tok : `**/${tok}`}`;
    const r = spawnSync("git", ["-C", dirname(import.meta.dirname), "ls-files", "-z", "--", spec], { encoding: "utf8", timeout: 30000 });
    if (r.error || r.status !== 0) {
      throw new Error(`git ls-files could not resolve ${tok}: ${r.error?.message ?? (r.stderr || `exit ${r.status}`).trim().split("\n")[0]}`);
    }
    const files = r.stdout.split("\0").filter((f) => f !== "");
    if (files.length === 0) throw new Error(`${tok} names no tracked file (write the repo path of the file the leg creates)`);
    if (files.length > MC_EXPAND_MAX) throw new Error(`${tok} names ${files.length} tracked files (write the repo path)`);
    return files;
  }

  close(): void {
    if (this.dir !== null) rmSync(this.dir, { recursive: true, force: true });
    this.dir = null;
  }
}

// A row sealed L1 or L2 must not name, in its Stop rule, a path merge-class reads as stricter than the row's
// class (row lo2385 was sealed L1 and edited scripts/nl-mergeq.sh, an L3 path, and the front door refused
// it after both seats approved). merge-class unable to answer is UNKNOWN for the row, never a pass.
function item7b(c: Ctx, L: Lint, row: Row): void {
  const cls = classOf(row);
  const want = ROW_RANK[cls];
  if (want === undefined || rowRepo(row) !== HOME_REPO) return;
  const stop = field(row.fields, "Stop rule");
  if (stop === null) return; // item 8 reports a missing Stop rule: line
  for (const tok of stopRulePaths(stop)) {
    try {
      // A bare name or wildcard stands for the tracked files it resolves to (the incident row named
      // `nl-mergeq.sh` with no directory); the first file over the row's class is the finding.
      for (const p of c.mc.expand(tok)) {
        const h = c.mc.hit(p);
        if (h.rank > want) {
          const strict = h.rank === 3 ? "L3" : "L2";
          const named = p === tok ? p : `${tok} (${p})`;
          L.fail(7, `Class: ${cls} but Stop rule path ${named} reads ${strict} in merge-class (${h.rows.join("; ")}); seal the row ${strict} or take the path out`, row.id);
          break;
        }
      }
    } catch (e) {
      L.unknown(7, `merge-class could not classify Stop rule path ${tok}: ${(e as Error).message}`, row.id);
    }
  }
}

// 8. NL rows: Stop rule carries the post-deploy clause; the brief carries R29's seat question.
function item8(c: Ctx, L: Lint, row: Row): void {
  const stop = field(row.fields, "Stop rule");
  if (stop === null) L.fail(8, "no Stop rule: line", row.id);
  if (!isNlRow(row)) return;
  if (stop !== null && !stop.includes(LIT_POST_DEPLOY)) L.fail(8, `NL row's Stop rule: lacks "${LIT_POST_DEPLOY}"`, row.id);
  const b = c.briefs.get(row.id);
  if (b != null && !b.includes(LIT_R29)) L.fail(8, `NL row's brief lacks R29's seat question "${LIT_R29}"`, row.id);
}

// 9. Done inside the sprint (R14).
function item9(c: Ctx, L: Lint, row: Row): void {
  const done = field(row.fields, "Done");
  if (done === null) L.fail(9, "no Done: line", row.id);
  else if (!/^(merged|merged\+deployed|closed\s+\S.*)$/.test(done.trim())) {
    L.fail(9, `Done: "${done}" is not merged, merged+deployed or closed <reason>`, row.id);
  }
  const approver = field(row.fields, host.approver);
  if (approver === null) L.fail(9, `no ${host.approver}: line`, row.id);
  else if (approver.trim() !== "none" && !quoted(approver)) L.fail(9, `${host.approver}: is neither none nor a quoted decision`, row.id);
  const cls = classOf(row);
  if (NOT_TEAM_CLASSES.includes(cls)) L.fail(9, `class ${cls} is ${roles.owner}'s or ${host.approver}'s, not a team row`, row.id);
  if (cls === "N2" || cls === "NF") {
    if (approver === null || approver.trim() === "none" || !quoted(approver)) L.fail(9, `${cls} row has no quoted yes on ${host.approver}:`, row.id);
  }
  if (cls === "N2") {
    const paths = field(row.fields, "N2-paths");
    const head = field(row.fields, "N2-head");
    if (paths === null || paths.trim() === "") L.fail(9, "N2 row has no N2-paths:", row.id);
    if (head === null) L.fail(9, "N2 row has no N2-head:", row.id);
    else if (!/^([0-9a-f]{40}|scope)$/.test(head.trim())) L.fail(9, `N2-head: "${head}" is not a 40-hex sha or scope`, row.id);
    else if (head.trim() === "scope") {
      const sc = field(row.fields, "N2-scope");
      if (sc === null || sc.trim() === "") L.fail(9, "N2-head: scope without an N2-scope: paragraph", row.id);
    }
  }
  // The row's own text, minus the field values that quote other people (Ready: reads, the approver's
  // words) wherever they sit on a line: every other field value, and every line that holds no
  // field, is scanned (G1).
  // The `## Row <id> — <what> (pts n)` heading text is row text too (K3).
  const scan: string[] = [row.heading];
  for (const { text, line } of row.lines) {
    const onLine = row.fields.filter((f) => f.line === line);
    if (onLine.length === 0) scan.push(text);
    for (const f of onLine) if (!QUOTED_FIELDS.includes(f.key)) scan.push(f.value);
  }
  for (const text of scan) {
    const lower = text.toLowerCase();
    for (const phrase of FORBIDDEN_END_STATES) {
      if (lower.includes(phrase)) L.fail(9, `row text says "${phrase}" (a row ends merged or closed inside the sprint)`, row.id);
    }
  }
  const b = c.briefs.get(row.id);
  if (c.mode === "seal" && b != null) {
    const finish = b.match(/^Finish line:.*$/m)?.[0] ?? "";
    for (const reason of finishStopFindings(finish, done ?? "", field(row.fields, "Stop rule") ?? "")) L.fail(9, reason, row.id);
  }
}

// 10. Flags (R15): an NL row whose brief names UF paths carries Flag:; key syntax; not already used.
function item10(c: Ctx, L: Lint, row: Row): void {
  const fv = field(row.fields, "Flag");
  const cls = classOf(row);
  const nl = isNlRow(row);
  const b = c.briefs.get(row.id);
  const uf = nl && b != null ? ufPathsIn(b) : [];
  if (fv === null) {
    if (uf.length) L.fail(10, `NL row's brief names user-facing paths (${uf.slice(0, 3).join(", ")}) and the row has no Flag:`, row.id);
    if (cls === "NF") L.fail(10, "NF row has no Flag:", row.id);
    return;
  }
  const v = fv.trim();
  if (v === "n/a") {
    if (nl && cls !== "N2") L.fail(10, "Flag: n/a is for N2 rows (an N2 path cannot be flagged)", row.id);
    return;
  }
  const none = /^none \((.+)\)$/.exec(v);
  if (none) {
    if (!RULING_ID_RE.test(none[1])) L.fail(10, `Flag: none must cite a ruling id: "${v}"`, row.id);
    return;
  }
  if (v === "none") return L.fail(10, "Flag: none must cite a ruling id: none (<ruling-id>)", row.id);
  const cleanup = /^cleanup (\S+)$/.exec(v);
  const key = cleanup ? cleanup[1] : v;
  if (!FLAG_KEY_RE.test(key)) return L.fail(10, `flag key "${key}" does not match ${FLAG_KEY_RE.source}`, row.id);
  // N1 (plan 1.7): an N2 path cannot be flagged; an N2 row says Flag: n/a.
  if (cls === "N2") return L.fail(10, `an N2 row cannot be flagged (Flag: ${v}); an N2 row says Flag: n/a`, row.id);
  if (cleanup) return;
  if (c.flagsUnreadable !== null) return L.unknown(10, c.flagsUnreadable, row.id);
  const known = c.flagKeys !== null && c.flagKeys.has(key);
  if (cls === "NF") {
    if (!known) L.fail(10, `NF row's flag ${key} is not in flags.tsv`, row.id);
  } else if (known) {
    L.fail(10, `flag key ${key} is already in flags.tsv`, row.id);
  }
}

// 11. Fits the slot: Committed: arithmetic holds and committed points ≤ --velocity.
function item11(c: Ctx, L: Lint): void {
  const cv = field(c.packet.header, "Committed");
  if (cv === null) return;
  const m = /^(.+?)\s*=\s*(\d+(?:\.\d+)?) pts$/.exec(cv.trim());
  if (!m) return L.fail(11, `Committed: "${cv}" is not "<row> (<pts>) + … = N pts"`);
  const total = parseFloat(m[2]);
  let sum = 0;
  const listed = new Set<string>();
  const parseList = (text: string, label: string): boolean => {
    for (const part of text.split("+").map((s) => s.trim()).filter((s) => s)) {
      const pm = /^(\S+) \((\d+)\)$/.exec(part);
      if (!pm) { L.fail(11, `${label}: "${part}" is not "<row> (<pts>)"`); return false; }
      const row = c.packet.rows.find((r) => r.id === pm[1]);
      if (!row) L.fail(11, `${label}: names row ${pm[1]}, which the packet does not have`);
      else if (row.pts !== parseInt(pm[2], 10)) L.fail(11, `${label}: row ${pm[1]} (${pm[2]}) differs from its heading (pts ${row.pts})`);
      listed.add(pm[1]);
      if (label === "Committed") sum += parseInt(pm[2], 10);
    }
    return true;
  };
  if (parseList(m[1], "Committed") && sum !== total) L.fail(11, `Committed: rows add to ${sum}, not ${total}`);
  const stretch = field(c.packet.header, "Stretch");
  if (stretch !== null && stretch.trim() !== "none") parseList(stretch, "Stretch");
  for (const r of c.packet.rows) {
    if (!listed.has(r.id)) L.fail(11, `row ${r.id} is in neither Committed: nor Stretch:`);
  }
  if (c.mode === "start" && c.slot && c.team) for (const [id, d] of mergedBefore(join(c.teamsRoot, c.team), basename(c.packetDir), c.slot.startMs)) if (` ${m[1]}`.includes(` ${id} (`)) L.fail(11, `row ${id} merged ${new Date(d.at).toISOString()} in ${d.packet}, before this slot; re-commit without it (A devteam-1-638)`);
  if (c.velocity === null) return L.unknown(11, "no --velocity <n> given (the caller passes the README velocity)");
  if (total > c.velocity) L.fail(11, `committed ${total} pts exceeds velocity ${c.velocity}`);
}

function listPackets(teamsRoot: string): string[] {
  const out: string[] = [];
  for (const team of readdirSync(teamsRoot)) {
    const pdir = join(teamsRoot, team, "packets");
    let keys: string[];
    try {
      if (!statSync(pdir).isDirectory()) continue;
      keys = readdirSync(pdir);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT" || (e as NodeJS.ErrnoException).code === "ENOTDIR") continue;
      throw e;
    }
    for (const k of keys) {
      const p = join(pdir, k, "packet.md");
      try {
        if (statSync(p).isFile()) out.push(p);
      } catch { /* a dir with no packet.md is not a packet */ }
    }
  }
  return out;
}

// For a scope that scope_valid refused: a note naming its repo when the registry marks it retired, else null.
function retiredNote(c: Ctx, scope: string): string | null {
  const repo = scope.split(":", 1)[0];
  if (c.projects === null || byRepo(c.projects, repo)?.status !== "retired") return null;
  return `repo ${repo} is retired (config/projects.json status retired)`;
}

// 12. Scopes: Assigned matches; each Scopes entry available (no other team's lease unexpired at
//     the slot start; no other sealed packet for the slot overlapping); one sealed packet per team
//     per slot; the allocation-file rule (--seal only); each row one Scope inside a packet scope,
//     repeated in its brief with the pre-push scope step; Resume: syntax.
function item12(c: Ctx, L: Lint): void {
  const p = c.packet;
  const assigned = field(p.header, "Assigned");
  if (assigned !== null && c.team !== null && c.slot !== null) {
    const am = parseAssigned(assigned);
    if (!am) L.fail(12, `Assigned: "${assigned}" is not "<team> slot <slot-key>"`);
    else {
      if (am.team !== c.team) L.fail(12, `Assigned: team ${am.team} differs from Team: ${c.team}`);
      if (am.slot !== c.slot.key) L.fail(12, `Assigned: slot ${am.slot} differs from Slot: ${c.slot.key}`);
    }
  }
  const scopesV = field(p.header, "Scopes");
  if (scopesV !== null) {
    const entries = splitScopes(scopesV);
    if (entries.length === 0) L.fail(12, "Scopes: names no scope");
    for (const e of entries) {
      const v = c.lib.valid(e);
      if (v === 2) L.unknown(12, `cannot run ${SCOPE_LIB} scope_valid`);
      else if (v === 1) {
        const retired = retiredNote(c, e);
        L.fail(12, retired ? `Scopes: "${e}": ${retired}` : `Scopes: "${e}" is not a valid scope (scope_valid, ${SCOPE_LIB})`);
      }
      else if (e.includes(":")) L.fail(12, `Scopes: ${e}: phase 1: repo scopes only`);
      else if (c.scopes.includes(e)) L.fail(12, `Scopes: names ${e} twice`);
      else c.scopes.push(e);
    }
  }
  // Rows.
  for (const row of p.rows) {
    const sf = fieldsNamed(row.fields, "Scope");
    if (sf.length !== 1) {
      L.fail(12, sf.length === 0 ? "no Scope: line" : `${sf.length} Scope: lines (a row has exactly one)`, row.id);
    } else {
      const s = sf[0].value.trim();
      const v = c.lib.valid(s);
      if (v === 2) L.unknown(12, `cannot run ${SCOPE_LIB} scope_valid`, row.id);
      else if (v === 1) {
        const retired = retiredNote(c, s);
        L.fail(12, retired ? `Scope: "${s}": ${retired}`
          : `Scope: "${s}" is not one valid scope: one repo, whole or <repo>:<prefix>[,<prefix>…] (scope_valid)`, row.id);
      }
      // Packet scopes are whole repos in phase 1, so "inside" is exactly scope_overlap = 0.
      else if (!c.scopes.some((ps) => c.lib.overlap(ps, s) === 0)) L.fail(12, `Scope: ${s} is inside no Scopes: entry`, row.id);
      const b = c.briefs.get(row.id);
      if (b != null) {
        const want = `Scope: ${sf[0].value.trim()}`;
        if (!b.split("\n").some((l) => l.trim() === want)) L.fail(12, `brief does not carry the row's "${want}" line`, row.id);
        if (!b.includes(LIT_SCOPE_STEP)) L.fail(12, `brief lacks the pre-push scope step "${LIT_SCOPE_STEP}"`, row.id);
      }
    }
    const resume = field(row.fields, "Resume");
    if (resume !== null && !/^worktree=(\/|~\/)\S+ head=[0-9a-f]{40}$/.test(resume.trim())) {
      L.fail(12, `Resume: "${resume}" is not "worktree=<abs path> head=<40-hex>"`, row.id);
    }
  }
  if (c.slot === null || c.team === null) return;
  // Leases (plan §4.5): another team's lease unexpired at this packet's slot start, overlapping.
  const leaseDir = join(process.env.HOME ?? "", DEFAULT_STATE_DIR, "scope-leases");
  let names: string[] = [];
  try {
    names = readdirSync(leaseDir);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") L.unknown(12, `cannot read lease store ${leaseDir}: ${(e as Error).message}`);
  }
  for (const n of names) {
    if (n.startsWith(".") || n === "claims") continue;
    const lp = join(leaseDir, n);
    let text: string | null;
    try {
      if (!statSync(lp).isFile()) continue;
      text = readMaybe(lp);
    } catch (e) {
      L.unknown(12, (e as Error).message);
      continue;
    }
    if (text === null) continue; // removed between readdir and read
    const lease = parseLeaseLine(text.split("\n")[0]);
    if (typeof lease === "string") { L.unknown(12, `lease ${lp}: ${lease}`); continue; }
    if (lease.team === c.team) continue;
    if (lease.expiresMs <= c.slot.startMs) continue;
    for (const s of c.scopes) {
      const ov = c.lib.overlap(s, lease.scope);
      if (ov === 2) L.unknown(12, `lease ${lp}: scope "${lease.scope}" is not valid (or ${SCOPE_LIB} failed)`);
      else if (ov === 0) {
        L.fail(12, `Scopes: ${s} is under ${lease.team}'s lease on ${lease.scope} (expires ${new Date(lease.expiresMs).toISOString()}, after the slot start)`);
      }
    }
  }
  // Other sealed packets assigned to the same slot.
  let others: string[] = [];
  try {
    others = listPackets(c.teamsRoot).filter((o) => resolve(o) !== resolve(c.path));
  } catch (e) {
    L.unknown(12, `cannot list packets under ${c.teamsRoot}: ${(e as Error).message}`);
  }
  for (const o of others) {
    let text: string | null;
    try { text = readMaybe(o); } catch (e) { L.unknown(12, (e as Error).message); continue; }
    if (text === null) continue;
    const op = parsePacket(text);
    if ((field(op.header, "Status") ?? "").trim() !== "ready") continue;
    const oa = parseAssigned(field(op.header, "Assigned"));
    if (!oa || oa.slot !== c.slot.key) continue;
    if (oa.team === c.team) {
      L.fail(12, `team ${c.team} already has a sealed packet for slot ${c.slot.key}: ${o}`);
      continue;
    }
    for (const e of splitScopes(field(op.header, "Scopes") ?? "")) {
      for (const s of c.scopes) {
        // An invalid scope in another packet (2) is that packet's own lint failure, not this one's.
        if (c.lib.overlap(s, e) === 0) L.fail(12, `Scopes: ${s} overlaps ${e} in ${oa.team}'s sealed packet for slot ${c.slot.key}: ${o}`);
      }
    }
  }
  // The allocation file (R35).
  const alloc = join(c.teamsRoot, "allocations", `${c.slot.key}.tsv`);
  let at: string | null = null;
  try { at = readMaybe(alloc); } catch (e) { return L.unknown(12, (e as Error).message); }
  if (at === null) return;
  const key = (field(p.header, "Sprint") ?? "").trim();
  if (c.mode === "seal") {
    return L.fail(12, `slot ${c.slot.key} already has an allocation file (${alloc}); no packet is newly assigned after its slot's budget is computed (R35)`);
  }
  const mine = at.split("\n").map((l) => l.trim().split(/\s+/)).filter((f) => f[0] === c.team);
  if (mine.length === 0) L.fail(12, `allocation file ${alloc} names no packet for ${c.team}`);
  else if (!mine.some((f) => f[1] === key)) L.fail(12, `allocation file ${alloc} names ${mine.map((f) => f[1]).join(", ")} for ${c.team}, not ${key}`);
}

function lint(mode: Mode, path: string, velocity: number | null): Finding[] {
  const L = new Lint();
  let text: string | null;
  try {
    text = readMaybe(path);
  } catch (e) {
    L.unknown("format", (e as Error).message);
    return L.findings;
  }
  if (text === null) {
    L.unknown("format", `no packet at ${path}`);
    return L.findings;
  }
  const packet = parsePacket(text);
  const packetDir = dirname(resolve(path));
  const team = field(packet.header, "Team")?.trim() ?? null;
  const slotV = field(packet.header, "Slot");
  const slotP = slotV === null ? null : parseSlot(slotV);
  let projects: Project[] | null = null;
  let projectsError: string | null = null;
  process.stderr.write(registryNote(process.env));
  try {
    projects = loadProjects(process.env.PACKET_LINT_PROJECTS || undefined); // a test's registry copy (test-packet-lint.sh)
  } catch (e) {
    projectsError = (e as Error).message;
  }
  const c: Ctx = {
    mode, path, packetDir, teamsRoot: resolve(packetDir, "..", "..", ".."), packet, team,
    slot: slotP !== null && typeof slotP !== "string" ? slotP : null,
    scopes: [], lib: new ScopeLib(SCOPE_LIB), velocity, briefs: new Map(), flagKeys: null, flagsUnreadable: null,
    projects, projectsError, mc: new MergeClassReader(HOME_REPO),
  };
  for (const row of packet.rows) {
    const bname = field(row.fields, "Brief");
    if (bname === null) continue;
    try {
      c.briefs.set(row.id, readMaybe(join(packetDir, basename(bname.trim()))));
    } catch (e) {
      L.unknown("format", (e as Error).message, row.id);
      c.briefs.set(row.id, undefined);
    }
  }
  try {
    c.flagKeys = readFlagKeys(join(packetDir, "..", "..", "flags.tsv"));
  } catch (e) {
    c.flagsUnreadable = (e as Error).message;
  }
  checkHeader(c, L);
  checkRowIds(c, L);
  checkTitle(c, L);
  checkWip(c, L);
  // A dry run of item 12 records a superset of its scope questions (valid says yes, overlap says
  // no), so one bash answers them all; a question it missed is still asked on its own.
  const rec = new ScopeLib(SCOPE_LIB);
  rec.record = [];
  item12({ ...c, scopes: [], lib: rec }, new Lint());
  c.lib.ask(rec.record);
  item12(c, L); // fills c.scopes, which item 12's row checks also need
  for (const row of packet.rows) {
    item1(c, L, row); item2(c, L, row); item3(c, L, row); item4(c, L, row); item5(c, L, row);
    item6(c, L, row); item7(c, L, row); item7b(c, L, row); item8(c, L, row); item9(c, L, row); item10(c, L, row);
  }
  for (const row of packet.overflowRows) item7b(c, L, row); // an Overflow row may be pulled up and merged too
  item11(c, L);
  c.mc.close();
  if (c.lib.failed) L.unknown(12, `${SCOPE_LIB} could not be loaded or run; scope answers are not a verdict`);
  return L.findings;
}

// --parse: the tab-separated view of this parser that team-carryover.sh and scope-lease.sh read
// (one parser, L3 ruling 2). `-` stands for a value the packet does not have or that does not
// parse; the readers decide what a missing value means. Lines, in this order:
//   packet <key|-> <team|-> <slot-key|-> <slot-start-epoch|-> <slot-end-epoch|->
//                                     key = Sprint:, team = Team:, slot from Slot: (parseSlot)
//   header <Key> <value>              every header field, in file order (tabs in a value → spaces)
//   assigned <team|-> <slot-key|->    Assigned: "<team> slot <slot-key>" (item 12's form)
//   scope <entry>                     each Scopes: entry (splitScopes: `(…)` comment stripped,
//                                     comma plus whitespace or whitespace between entries)
//   row <id> <pts|-> <repo|-> <seat,seat|-> [overflow]
//                                     every `## Row` section: the packet's rows, then the ones under
//                                     `## Overflow`, which carry a sixth column `overflow` (X2)
//   rfield <id> <Key> <value|->       after each row line, one per ROW_FIELDS key, in that order: the
//                                     row's Scope:, Merge:, Class: and Flag: value as field() reads it
//                                     (team-merge.sh, the front door; the row's Seats are the row
//                                     line's fifth column; in `Class: L1 · Merge: …` the Class: value
//                                     is what stands before the ` · `)
//   pulls <id> (<pts|unknown>), …     once, last, when a receipts/<id>/ directory is no row: a ruled
//                                     pull, pts from its row.pull event (lib/teams/packet-checks.ts)
// Exit 2 when the packet cannot be read, a row id repeats (main or Overflow), events.jsonl exists
// and cannot be read, or a row with a receipts/<id>/target has no readable seat name in Seats:
// (nothing is printed); a header that is missing or malformed is a `-`.
const ROW_FIELDS = ["Scope", "Merge", "Class", "Flag"];
function parseCli(path: string): number {
  let text: string | null;
  try { text = readMaybe(path); } catch (e) { console.error(`packet-lint: ${(e as Error).message}`); return 2; }
  if (text === null) { console.error(`packet-lint: no packet at ${path}`); return 2; }
  const p = parsePacket(text);
  // Structural errors the readers cannot count around (K5, X1, X2): a repeated row id (main or
  // Overflow), or a row with a receipts/<id>/target (a PR the sprint opened) and no readable seat
  // name in Seats:. A receipts/<id>/ directory whose id is no row is a ruled pull.
  // A row heading after the rows end is refused here too. Only this
  // problem: the others stay lint-only, so older packets still parse.
  const lateRow = p.problems.find((prob) => / sits after ## /.test(prob));
  if (lateRow) { console.error(`packet-lint: ${lateRow} in ${path}`); return 2; }
  const allRows = [...p.rows, ...p.overflowRows];
  const ids = new Set<string>();
  for (const r of allRows) {
    if (ids.has(r.id)) { console.error(`packet-lint: row id ${r.id} appears more than once in ${path}`); return 2; }
    ids.add(r.id);
  }
  const receipts = join(dirname(resolve(path)), "receipts");
  let receiptIds: string[] = [];
  try {
    receiptIds = existsSync(receipts) ? readdirSync(receipts).filter((n) => statSync(join(receipts, n)).isDirectory()) : [];
  } catch (e) { console.error(`packet-lint: cannot read ${receipts}: ${(e as Error).message}`); return 2; }
  let pulls: string | null;
  try { pulls = pullsLine(ruledPulls(dirname(resolve(path)), ids, receiptIds)); } catch (e) { console.error(`packet-lint: ${(e as Error).message}`); return 2; }
  // A seat name is readable when it holds a letter or a digit: `-`, empty and bare punctuation name no seat.
  const readable = (sv: string | null): boolean => sv !== null && parseSeats(sv).seats.some((s) => /[\p{L}\p{N}]/u.test(s));
  for (const r of allRows) {
    if (readable(field(r.fields, "Seats"))) continue;
    if (existsSync(join(receipts, r.id, "target"))) {
      console.error(`packet-lint: row ${r.id} has a receipts/${r.id}/target and no readable Seats: line in ${path}`);
      return 2;
    }
  }
  const dash = (s: string | null | undefined): string => {
    const t = (s ?? "").replace(/\t/g, " ").trim();
    return t === "" ? "-" : t;
  };
  const slotV = field(p.header, "Slot");
  const slot = slotV === null ? null : parseSlot(slotV);
  const ok = slot !== null && typeof slot !== "string";
  const out = [[
    "packet", dash(field(p.header, "Sprint")), dash(field(p.header, "Team")), ok ? slot.key : "-",
    ok ? String(slot.startMs / 1000) : "-", ok ? String(slot.endMs / 1000) : "-",
  ].join("\t")];
  for (const f of p.header) out.push(["header", f.key, f.value.replace(/\t/g, " ").trim()].join("\t"));
  const am = parseAssigned(field(p.header, "Assigned"));
  out.push(["assigned", am ? am.team : "-", am ? am.slot : "-"].join("\t"));
  for (const s of splitScopes(field(p.header, "Scopes") ?? "")) out.push(["scope", s].join("\t"));
  for (const r of allRows) {
    const sv = field(r.fields, "Seats");
    const seats = sv === null ? [] : parseSeats(sv).seats;
    const cols = ["row", r.id, r.pts === null ? "-" : String(r.pts), rowRepo(r) ?? "-", seats.length ? seats.join(",") : "-"];
    if (p.overflowRows.includes(r)) cols.push("overflow");
    out.push(cols.join("\t"));
    for (const k of ROW_FIELDS) out.push(["rfield", r.id, k, dash(field(r.fields, k))].join("\t"));
  }
  if (pulls !== null) out.push(pulls);
  process.stdout.write(out.join("\n") + "\n");
  return 0;
}

function usage(): number {
  console.error("usage: packet-lint.ts --seal|--start <packet.md> --velocity <n>\n       packet-lint.ts --parse <packet.md>\n       packet-lint.ts --per-frame <packet.md> <row>");
  return 2;
}

function main(argv: string[]): number {
  let mode: Mode | "parse" | null = null;
  let path: string | null = null;
  let velocity: number | null = null;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--seal" || a === "--start" || a === "--parse") {
      if (mode !== null) return usage();
      mode = a.slice(2) as Mode | "parse";
      path = argv[++i] ?? null;
    } else if (a === "--velocity") {
      const v = Number(argv[++i]);
      if (!Number.isFinite(v) || v < 0) return usage();
      velocity = v;
    } else {
      return usage();
    }
  }
  if (mode === null || path === null) return usage();
  if (mode === "parse") return parseCli(path);
  const findings = lint(mode, path, velocity);
  for (const f of findings) {
    const where = f.item === "format" ? "format" : `item ${f.item}`;
    console.log(`${f.kind} ${where}${f.row !== undefined ? ` row ${f.row}` : ""}: ${f.msg}`);
  }
  const verdict = findings.some((f) => f.kind === "FAIL") ? "FAIL" : findings.length ? "UNKNOWN" : "PASS";
  console.log(`packet-lint: ${verdict} --${mode} ${path}`);
  return verdict === "PASS" ? 0 : verdict === "FAIL" ? 1 : 2;
}

process.exitCode = process.argv[2] === "--per-frame" ? perFrameCli(process.argv[3], process.argv[4]) : main(process.argv.slice(2));
