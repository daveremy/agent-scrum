// packet.ts — the one parser for a team sprint packet (slice 1b.1, plan §2.2).
// Node 22.23 (types stripped natively). Zero dependencies.
//
// Every consumer reads packets through this file: scripts/packet-lint.ts (imports it), and
// scripts/team-carryover.sh and scripts/scope-lease.sh (call `node scripts/packet-lint.ts --parse
// <packet.md>`, which prints this parser's result as tab-separated lines). Do not write a second
// parser.
//
// Format (docs/teams/packet-format.md): a `# Packet <key> — <name>` title, header lines, then
// one `## Row <id> — <what> (pts <n>)` section per row, then `## Overflow` / `## Not this sprint`.
// The rows end at the first `## Overflow` or `## Not this sprint` heading: a `## Row` section
// after it (Overflow lists spare rows in the row shape) is never a packet row. The Overflow ones
// are returned apart, in `overflowRows`, because a freed slot may pull one up and open its PR
// before the packet is re-sealed (X2): the readers that count PRs (--parse, team-carryover.sh)
// treat them as rows; the lint does not.
// A field line holds one or more `Key: value` pieces separated by ` · `. A piece that does not
// start with a known key belongs to the field before it (so `Ready: reads <ts> · log: … · open
// PRs: …` is one `Ready` field).

import { spawnSync } from "node:child_process";
import { host } from "./teams/host.ts";
import { isTeamInstance, roles, teamInstanceSource } from "./teams/roles.ts";

// The row-class-to-repo map is built from host.repos.
export const CLASS_REPO: Record<string, string> = Object.fromEntries(Object.entries(host.repos).flatMap(([key, repo]) => (repo.classes ?? []).map((cls) => [cls, key])));

export const HEADER_KEYS = [
  "Team", "Sprint", "Slot", "Boundary", "Status", "Sealed", "Scopes", "Assigned",
  "Week goal", "Budget", "Committed", "Stretch",
] as const;

export const ROW_KEYS = [
  "Ready", "Precondition", "Class", "Merge", "Scope", "Done", host.approver, "Flag", "Class-allow",
  "N2-paths", "N2-head", "N2-scope", "Seats", "Engine", "Route", "Brief", "Open questions",
  "Stop rule", "Resume",
] as const;

// Ruling 9: the model tokens a seat or an engine may name.
export const ENGINE_TOKENS = ["sol", "astra", "opus", "sonnet", "fable", "grok", "agy"] as const;

// A ruling id: a team ruling (`devteam-1-17`, rulings.md) or a plan ruling (`R23`).
export const RULING_ID_RE = new RegExp(`\\b(?:${teamInstanceSource()}-\\d+|R\\d+)\\b`);

export interface Field {
  key: string;
  value: string;
  line: number; // 1-based line number in packet.md
}

export interface Row {
  id: string;
  heading: string;
  pts: number | null;
  line: number;
  fields: Field[];
  lines: { text: string; line: number }[]; // every line of the section, heading excluded
}

export interface Packet {
  titleKey: string | null;
  titleName: string | null;
  header: Field[];
  preamble: string; // the lines before the first `## Row` heading
  rows: Row[];
  overflowRows: Row[]; // `## Row` sections under `## Overflow`, in file order (not packet rows)
  sections: string[]; // `## ` headings that are not rows, in order
  problems: string[]; // structural problems the parser found (lint reports them as `format`)
}

export interface Slot {
  key: string;
  startMs: number;
  endMs: number;
  minutes: number;
}

export interface Scope {
  repo: string;
  prefixes: string[]; // empty = the whole repo
  text: string;
}

function startsWithKey(piece: string, keys: readonly string[]): string | null {
  for (const k of keys) {
    if (piece === `${k}:` || piece.startsWith(`${k}: `)) return k;
  }
  return null;
}

function splitPieces(line: string): string[] {
  return line.split(" · ").map((p) => p.trim()).filter((p) => p.length > 0);
}

// Parse the fields on one line into `into`; returns false when the line starts with no known key.
function parseFieldLine(line: string, lineNo: number, keys: readonly string[], into: Field[]): boolean {
  const pieces = splitPieces(line);
  if (pieces.length === 0) return false;
  if (startsWithKey(pieces[0], keys) === null) return false;
  let current: Field | null = null;
  for (const piece of pieces) {
    const k = startsWithKey(piece, keys);
    if (k !== null) {
      current = { key: k, value: piece.slice(k.length + 1).trim(), line: lineNo };
      into.push(current);
    } else if (current !== null) {
      current.value = `${current.value} · ${piece}`;
    }
  }
  return true;
}

const ROW_HEADING_RE = /^## Row (\S+) [—–-] (.*)$/;
const PTS_RE = /\(pts (\d+)\)\s*$/;
const TITLE_RE = /^# Packet (\S+) [—–-] (.+)$/;
// The packet's rows end at the first of these headings (N3). Overflow lists spare rows in the row
// shape (`## Row <id> — <what> (pts <n>)` and its field lines) so one can be moved up unchanged.
// Nothing after this heading is a packet row: it is not linted and not in Committed:/Stretch:.
// The Overflow ones are in `overflowRows`, which --parse prints (marked) and team-carryover.sh counts.
const ROWS_END_RE = /^## (?:Overflow|Not this sprint)\s*$/;

export function parsePacket(text: string): Packet {
  const packet: Packet = {
    titleKey: null, titleName: null, header: [], preamble: "", rows: [], overflowRows: [], sections: [], problems: [],
  };
  const lines = text.split("\n");
  const firstRow = lines.findIndex((l) => ROW_HEADING_RE.test(l.replace(/\r$/, "")));
  packet.preamble = lines.slice(0, firstRow < 0 ? lines.length : firstRow).join("\n");
  let row: Row | null = null;
  let inOther = false;
  let rowsEnded = false;
  let inOverflow = false; // after `## Overflow`, until the next heading that is not a `## Row`
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i].replace(/\r$/, "");
    const lineNo = i + 1;
    if (/^\s*`+## Row /.test(raw)) packet.problems.push(`line ${lineNo}: a row heading begins with a backtick`);
    if (rowsEnded) {
      if (raw.startsWith("## ")) {
        const m = ROW_HEADING_RE.exec(raw);
        if (m && inOverflow) {
          const pm = PTS_RE.exec(m[2]);
          row = { id: m[1], heading: m[2].trim(), pts: pm ? parseInt(pm[1], 10) : null, line: lineNo, fields: [], lines: [] };
          packet.overflowRows.push(row);
          continue;
        }
        // a row heading after `## Not this sprint` (or a later heading) is refused, not dropped.
        if (m) packet.problems.push(`line ${lineNo}: row ${m[1]} sits after ## ${packet.sections.at(-1)}, where no row is read`);
        row = null;
        inOverflow = ROWS_END_RE.test(raw) && raw.slice(3).trim() === "Overflow";
        packet.sections.push(raw.slice(3).trim());
      } else if (row !== null) {
        row.lines.push({ text: raw, line: lineNo });
        parseFieldLine(raw, lineNo, ROW_KEYS, row.fields);
      }
      continue;
    }
    if (ROWS_END_RE.test(raw)) {
      packet.sections.push(raw.slice(3).trim());
      row = null;
      rowsEnded = true;
      inOverflow = raw.slice(3).trim() === "Overflow";
      continue;
    }
    if (raw.startsWith("# ") && !raw.startsWith("## ")) {
      const m = TITLE_RE.exec(raw);
      if (m && packet.titleKey === null && packet.rows.length === 0) {
        packet.titleKey = m[1];
        packet.titleName = m[2].trim();
      } else {
        packet.problems.push(`line ${lineNo}: unexpected title line`);
      }
      continue;
    }
    if (raw.startsWith("## ")) {
      const m = ROW_HEADING_RE.exec(raw);
      if (m) {
        const pm = PTS_RE.exec(m[2]);
        row = { id: m[1], heading: m[2].trim(), pts: pm ? parseInt(pm[1], 10) : null, line: lineNo, fields: [], lines: [] };
        packet.rows.push(row);
        inOther = false;
      } else {
        packet.sections.push(raw.slice(3).trim());
        row = null;
        inOther = true;
      }
      continue;
    }
    if (row !== null) {
      row.lines.push({ text: raw, line: lineNo });
      parseFieldLine(raw, lineNo, ROW_KEYS, row.fields);
    } else if (!inOther) {
      parseFieldLine(raw, lineNo, HEADER_KEYS, packet.header);
    }
  }
  if (packet.titleKey === null) packet.problems.push("no `# Packet <key> — <name>` title line");
  const seen = new Set<string>();
  for (const r of [...packet.rows, ...packet.overflowRows]) {
    if (seen.has(r.id)) packet.problems.push(`row id ${r.id} appears more than once`);
    seen.add(r.id);
  }
  return packet;
}

export function fieldsNamed(fields: Field[], key: string): Field[] {
  return fields.filter((f) => f.key === key);
}

export function field(fields: Field[], key: string): string | null {
  const f = fields.find((x) => x.key === key);
  return f ? f.value : null;
}

// `Slot: 2026-10-21-9a (09:00–12:00 MST)`. The slot length comes from this line (ruling 4).
// Time zones: MST (Arizona, UTC-7, no DST) and UTC. Anything else is a parse error.
const TZ_OFFSETS: Record<string, string> = { MST: "-07:00", UTC: "+00:00" };

// One reading of a Boundary:/Slot: time (fix round 2, K6): the ISO-8601 instant shape
// scope-lease.sh's iso_epoch applies before `date -d` — a date, a time and an offset (Z, ±HH,
// ±HHMM or ±HH:MM). Date.parse alone accepts "Wed, 21 Oct 2026 19:00:00 GMT", a string with no
// offset (read in the local zone) and 2026-02-31 (rolled to March), so none of those reach it.
// Returns epoch milliseconds, or null when the text has another shape or an impossible date.
const ISO_INSTANT_RE =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d+))?)?(?:(Z)|([+-])(\d{2})(?::?(\d{2}))?)$/;
export function isoInstantMs(text: string): number | null {
  const m = ISO_INSTANT_RE.exec(text);
  if (!m) return null;
  const [y, mo, d, h, mi] = [m[1], m[2], m[3], m[4], m[5]].map(Number);
  const sec = m[6] === undefined ? 0 : Number(m[6]);
  const day = new Date(Date.UTC(y, mo - 1, d));
  if (day.getUTCFullYear() !== y || day.getUTCMonth() !== mo - 1 || day.getUTCDate() !== d) return null;
  if (h > 23 || mi > 59 || sec > 59) return null;
  let offMin = 0;
  if (m[8] === undefined) {
    const oh = Number(m[10]);
    const om = m[11] === undefined ? 0 : Number(m[11]);
    if (oh > 23 || om > 59) return null;
    offMin = (m[9] === "-" ? -1 : 1) * (oh * 60 + om);
  }
  const frac = m[7] === undefined ? 0 : Number(`0.${m[7]}`) * 1000;
  return Date.UTC(y, mo - 1, d, h, mi, sec) + Math.floor(frac) - offMin * 60000;
}
const SLOT_RE = /^(\S+) \((\d{2}):(\d{2})\s*[–-]\s*(\d{2}):(\d{2}) ([A-Z]+)\)$/;

export function parseSlot(value: string): Slot | string {
  const m = SLOT_RE.exec(value.trim());
  if (!m) return `Slot: "${value}" is not "<slot-key> (HH:MM–HH:MM MST)"`;
  const [, key, sh, sm, eh, em, tz] = m;
  const dm = /^(\d{4}-\d{2}-\d{2})/.exec(key);
  if (!dm) return `Slot: key "${key}" does not start with YYYY-MM-DD`;
  const off = TZ_OFFSETS[tz];
  if (off === undefined) return `Slot: time zone "${tz}" is not one of ${Object.keys(TZ_OFFSETS).join(", ")}`;
  const startMs = isoInstantMs(`${dm[1]}T${sh}:${sm}:00${off}`);
  let endMs = isoInstantMs(`${dm[1]}T${eh}:${em}:00${off}`);
  if (startMs === null || endMs === null) return `Slot: "${value}" has an invalid date or time`;
  if (endMs <= startMs) endMs += 24 * 3600 * 1000;
  return { key, startMs, endMs, minutes: Math.round((endMs - startMs) / 60000) };
}

// The scope GRAMMAR and the OVERLAP rule live in one place, scripts/lib/scope.sh (scope_valid,
// scope_overlap; shared with scope-lease.sh and scope-check.sh). This file only splits a scope
// that scope.sh accepted into its repo and prefixes; it never decides validity or overlap itself.
export function parseScope(value: string): Scope | string {
  const text = value.trim();
  const m = /^([^:\s]+)(?::(\S+))?$/.exec(text);
  if (!m) return `scope "${text}" is not <repo> or <repo>:<prefix>[,<prefix>…] (one repo, no spaces)`;
  return { repo: m[1], prefixes: m[2] === undefined ? [] : m[2].split(","), text };
}

// `Scopes:` entries (the grammar scope-lease.sh reads): a trailing `(…)` comment is stripped, then
// entries are separated by a comma plus whitespace, or by whitespace. A prefix list inside one
// entry has no spaces, so `alpha,beta` is ONE (invalid) entry.
export function splitScopes(value: string): string[] {
  const i = value.indexOf("(");
  const v = i >= 0 ? value.slice(0, i) : value;
  return v.split(/,\s+|\s+/).map((s) => s.trim()).filter((s) => s.length > 0);
}

// `Assigned: devteam-1 slot 2026-10-21-9a` → { team, slot }; null when the value has another shape.
export function parseAssigned(value: string | null): { team: string; slot: string } | null {
  const m = /^(\S+) slot (\S+)$/.exec((value ?? "").trim());
  return m ? { team: m[1], slot: m[2] } : null;
}

// Calls into scripts/lib/scope.sh. Every answer is 0 (yes), 1 (no) or 2 (cannot say: an invalid
// scope for overlap, or the library could not be loaded or run). Answers are cached per call.
// Sourcing scope.sh costs a `node scripts/lo.ts projects map` run, so ask() answers a whole batch
// of questions from one bash; `record` lists questions instead of asking them.
export class ScopeLib {
  private cache = new Map<string, number>();
  private lib: string;
  failed = false; // the library itself could not be loaded or run (→ UNKNOWN, never a verdict)
  record: string[][] | null = null; // recording: valid answers yes, overlap answers no
  constructor(lib: string) { this.lib = lib; }
  private call(fn: string, args: string[]): number {
    if (this.record !== null) { this.record.push([fn, ...args]); return fn === "scope_valid" ? 0 : 1; }
    this.ask([[fn, ...args]]);
    return this.cache.get([fn, ...args].join("\u0000")) ?? 2;
  }
  ask(questions: string[][]): void {
    const todo = [...new Map(questions.map((q) => [q.join("\u0000"), q])).entries()].filter(([k]) => !this.cache.has(k));
    if (todo.length === 0) return;
    // Per question: its word count, then the words; one exit code per line comes back.
    const script = '. "$1" >/dev/null || exit 3; shift; while [ $# -gt 0 ]; do ( "${@:2:$1}" ) >/dev/null; echo $?; shift $(($1 + 1)); done';
    const r = spawnSync("bash", ["-c", script, "scope-lib", this.lib, ...todo.flatMap(([, q]) => [String(q.length), ...q])], {
      stdio: ["ignore", "pipe", "ignore"], encoding: "utf8", timeout: 30000,
    });
    const codes = (r.stdout ?? "").split("\n");
    todo.forEach(([k], i) => {
      const ok = /^[012]$/.test(codes[i] ?? ""); // no line: the bash died or could not source scope.sh
      if (!ok) this.failed = true;
      this.cache.set(k, ok ? Number(codes[i]) : 2);
    });
  }
  valid(scope: string): number { return this.call("scope_valid", [scope]); }
  overlap(a: string, b: string): number { return this.call("scope_overlap", [a, b]); }
}

// `Seats: two: astra, then Opus (implementer sol); brief asks …` → ["astra", "opus"].
// A leading count word is returned separately so lint can compare it with the list.
const COUNT_WORDS: Record<string, number> = { one: 1, two: 2, three: 3, four: 4 };

export function parseSeats(value: string): { seats: string[]; count: number | null } {
  let v = value.trim();
  let count: number | null = null;
  const cm = /^(\w+):\s*/.exec(v);
  if (cm && (COUNT_WORDS[cm[1].toLowerCase()] !== undefined || /^\d+$/.test(cm[1]))) {
    count = COUNT_WORDS[cm[1].toLowerCase()] ?? parseInt(cm[1], 10);
    v = v.slice(cm[0].length);
  }
  // strip innermost brackets first, repeatedly, so a note holding brackets goes whole.
  for (let prev = ""; prev !== v; ) { prev = v; v = v.replace(/\([^()]*\)/g, " "); }
  v = v.split(";")[0];
  const seats = v
    .split(/,|\bthen\b/)
    .map((s) => s.trim().toLowerCase())
    .filter((s) => s.length > 0);
  return { seats, count };
}

// `Engine: sol, effort high` → "sol" (the model token: the first word, lowercased).
export function engineToken(value: string): string {
  const m = /^\s*([A-Za-z0-9.-]+)/.exec(value);
  return m ? m[1].toLowerCase() : "";
}

// The repo a row's `Scope:` names, or null when it does not parse.
export function rowRepo(row: Row): string | null {
  const v = field(row.fields, "Scope");
  if (v === null) return null;
  const s = parseScope(v);
  return typeof s === "string" ? null : s.repo;
}

export function isNlRow(row: Row): boolean {
  const cls = field(row.fields, "Class");
  const repo = rowRepo(row);
  return (repo !== null && repo === CLASS_REPO.N1) || (cls !== null && /^N/.test(cls.trim()));
}

// a read row (NL, WIP: plan, Done closes on a posted comment) merges no code, so it names no seats and no engine token.
export function isReadRow(row: Row): boolean {
  const plan = row.lines.flatMap((l) => l.text.split(" · ")).some((p) => p.trim() === "WIP: plan");
  return isNlRow(row) && plan && /^closed\b.*\b(posted|comment)\b/i.test((field(row.fields, "Done") ?? "").trim());
}

// a header sentence (cut at `;` and sentence ends) that names the row and says "<owner> merges".
const OWNER_MERGES = new RegExp(`${roles.owner} merges`, "i");
function headerPinsOwner(preamble: string, rowId: string): boolean {
  const id = new RegExp(`(?<![\\w.#-])${rowId.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\w-])`);
  return preamble.split(/;|[.!?][*"')\]]*(?=\s|$)|\n/).some((s) => id.test(s) && OWNER_MERGES.test(s));
}

// A team instance in `Merge:` must agree with the row text, packet header and repo's registry row.
// The owner needs merge=<owner>; a per-frame row may name the owner on a merge=team repo.
export function mergeOwnerProblem(rowText: string, inst: string, project?: { repo: string; merge: string }, header?: { preamble: string; rowId: string }, perFrame = false): string {
  const owner = roles.owner;
  const isOwner = (m?: string) => m === "owner" || m === owner;
  if (inst === owner) {
    if (isOwner(project?.merge) || (perFrame && project?.merge === "team")) return "";
    return project ? `Merge: names ${owner} but ${project.repo} is merge=${project.merge} in config/projects.json` : `Merge: names ${owner} but the row's repo has no row in config/projects.json`;
  }
  if (!isTeamInstance(inst)) return "";
  if (OWNER_MERGES.test(rowText)) return `row text says ${owner} merges but Merge: names ${inst}`;
  if (header && headerPinsOwner(header.preamble, header.rowId)) return `the packet header says ${owner} merges row ${header.rowId} but Merge: names ${inst}`;
  return isOwner(project?.merge) ? `Merge: names ${inst} but ${project!.repo} is merge=${owner} in config/projects.json` : "";
}

// The stderr line that names a swapped registry copy; "" when PACKET_LINT_PROJECTS is empty.
export const registryNote = (env: NodeJS.ProcessEnv): string =>
  env.PACKET_LINT_PROJECTS ? `packet-lint: project registry from PACKET_LINT_PROJECTS=${env.PACKET_LINT_PROJECTS}\n` : "";

// Lease first line (plan §4.5): `team=<t> packets=<k>[,<k>] scope=<scope> taken=<iso> expires=<iso> by=<who>`.
export interface Lease {
  team: string;
  packets: string[];
  scope: string;
  expiresMs: number;
}

export function parseLeaseLine(line: string): Lease | string {
  const kv: Record<string, string> = {};
  for (const tok of line.trim().split(/\s+/)) {
    const i = tok.indexOf("=");
    if (i > 0) kv[tok.slice(0, i)] = tok.slice(i + 1);
  }
  for (const k of ["team", "scope", "expires"]) {
    if (!kv[k]) return `lease line has no ${k}=`;
  }
  const expiresMs = Date.parse(kv.expires);
  if (!Number.isFinite(expiresMs)) return `lease expires="${kv.expires}" is not an ISO time`;
  return { team: kv.team, packets: (kv.packets ?? "").split(",").filter((p) => p), scope: kv.scope, expiresMs };
}
