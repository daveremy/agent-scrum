// Sprint points counted where the PR merges (merged = done from sprint 275bz; approved 2026-11-01 21:54
// by the approver). A row's points count in the sprint whose approved.tsv holds its `merged` line,
// including a merge-only entry (a PR approved or handed in an earlier packet). A plan row (no PR, no
// receipts/<row>/target) counts where its `closed` line is. Each row counts once: an
// entry already merged or closed in an earlier packet of the team is listed as `earlier`, never
// added. A row approved or handed but not merged yet is listed and not added. The packet's own
// `row.stage` events also count: a merged event of a row the door never saw, and a closed
// event with no PR (a row that posted or closed). A row's own `Done:` line declares how it ends
// (doneEnd below), and the event of that end counts it. Read by
// scripts/team-points.ts, which scripts/team-carryover.sh --points runs.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { read } from "./events.ts";

export type Counted = "merged" | "closed" | "handed";
export type Pending = "approved-unmerged" | "handed";
/** How a row's `Done:` line says it ends: its first word. `closed` and `posted` end with no PR. */
export type DoneEnd = "merged" | "closed" | "posted" | "handed";
const DONE_END = new Map<string, DoneEnd>([["merged", "merged"], ["merged+deployed", "merged"], ["closed", "closed"], ["posted", "posted"], ["handed", "handed"]]);
/** The declared end of a `Done:` value (the text after `Done:`), or null when its first word is none of the four. */
export function doneEnd(done: string): DoneEnd | null {
  return DONE_END.get(done.trim().split(/\s+/, 1)[0]) ?? null;
}
export interface PlannedRowPts { id: string; pts: number }
/** `at`: the first `merged` or `closed` line of the pair in the packet; NaN while it has none. */
export interface Entry { repo: string; pr: string; row: string; at: number; last: string; /** first `handed` line */ handed?: number }
export interface PointsReport {
  total: number;
  /** points per class */
  by: Record<Counted, number>;
  counted: { class: Counted; row: string; pts: number; repo: string; pr: string }[];
  /** approved or handed in this packet, not merged yet: listed, never added */
  pending: { class: Pending; row: string; pts: number; repo: string; pr: string }[];
  /** entries merged or closed in an earlier packet: listed, never added */
  earlier: { row: string; pts: number; repo: string; pr: string; packet: string }[];
  duplicates: { row: string; repo: string; pr: string }[];
}

const OPENS = new Set(["approved", "discovered", "handed", "merged"]);
const STATE = new Set(["approved", "discovered", "handed", "merged", "closed"]);
const DONE = new Set(["merged", "closed"]);

/** One approved.tsv line: `<ts> <event> <repo> <pr|iid> <row> <detail>`, tab- or space-separated. */
function fields(line: string): string[] | null {
  if (/^\s*#/.test(line) || !line.trim()) return null;
  const f = line.includes("\t") ? line.split("\t") : line.trim().split(/\s+/);
  return f.length >= 5 ? f : null;
}

function epoch(ts: string, file: string): number {
  const ms = Date.parse(ts);
  if (Number.isNaN(ms)) throw new Error(`${file}: timestamp '${ts}' is not ISO`);
  return ms;
}

export interface Packet {
  /** (repo, pr) -> its first done (merged or closed) time and its last state event */
  entries: Map<string, Entry>;
}

/**
 * `planRow(row)` says a row is a plan row: a comment, no PR, so no `receipts/<row>/target`. Its
 * `closed` line (`closed <repo> <issue> <row> forge plan-approved`) has no approval line before it,
 * and is the row's only event: it opens the entry. Without `planRow` a bare closed
 * line opens nothing.
 */
export function readApproved(file: string, planRow?: (row: string) => boolean): Packet {
  const entries = new Map<string, Entry>();
  if (!existsSync(file)) return { entries };
  for (const line of readFileSync(file, "utf8").split("\n")) {
    const f = fields(line.replace(/\r$/, ""));
    if (!f) continue;
    const [ts, event, repo, pr, row] = f;
    if (!STATE.has(event)) continue;
    const key = `${repo} ${pr}`;
    const at = epoch(ts, file);
    let e = entries.get(key);
    if (!e) {
      // A bare closed line of a row with a PR opens nothing: closed is not merged.
      if (!OPENS.has(event) && !(event === "closed" && planRow?.(row))) continue;
      e = { repo, pr, row, at: NaN, last: event };
      entries.set(key, e);
    }
    e.last = event === "discovered" ? "approved" : event;
    if (event === "handed" && !(at >= (e.handed ?? Infinity))) e.handed = at;
    if (DONE.has(event) && !(at >= e.at)) e.at = at;
  }
  return { entries };
}

/** A plan row has no PR, so its packet holds no `receipts/<row>/target` for it. */
const isPlanRow = (packetDir: string) => (row: string) => !existsSync(join(packetDir, "receipts", row, "target"));

/**
 * The earliest merge or close of each (repo, pr, row) in every packet of the team except `key`. The row is
 * part of the key because a repo key can restart its PR numbers.
 */
export interface Done { at: number; packet: string; row: string }
function earlierDone(teamDir: string, key: string): Map<string, Done> {
  const out = new Map<string, Done>();
  const root = join(teamDir, "packets");
  if (!existsSync(root)) return out;
  for (const dir of readdirSync(root).sort()) {
    if (dir === key) continue;
    const file = join(root, dir, "approved.tsv");
    for (const e of readApproved(file, isPlanRow(join(root, dir))).entries.values()) {
      const k = `${e.repo} ${e.pr} ${e.row}`;
      const cur = out.get(k);
      if (!Number.isNaN(e.at) && (!cur || e.at < cur.at)) out.set(k, { at: e.at, packet: dir, row: e.row });
    }
  }
  return out;
}

/** Per row, the packet and time of its first merge or close before `beforeMs` in the team's other packets. */
export function mergedBefore(teamDir: string, key: string, beforeMs: number): Map<string, Done> {
  return new Map([...earlierDone(teamDir, key).values()].filter((d) => d.at < beforeMs).map((d): [string, Done] => [d.row, d]));
}

/**
 * Pulled rows. A `row.pull` with `from: F` in sprint S's events.jsonl says S pulled
 * the row out of packet F. Its merged line sits in F's approved.tsv (the door writes to the
 * --packet dir), but the row counts in S when that merge is before S's first `sprint.wrap`
 * (or S has not wrapped). F then lists it as counted earlier. A merge after S's wrap counts in F.
 */
interface Pulls { wrap?: number; from: Map<string, { from: string; pts: number }>; merged: Set<string>; /** `<row> <stage>` of each merged or closed event, with its time */ done: Map<string, number> }
function pullsOf(teamDir: string, key: string): Pulls {
  const out: Pulls = { from: new Map(), merged: new Set(), done: new Map() };
  for (const e of read(join(teamDir, "packets", key, "events.jsonl")).events) {
    const at = Date.parse(e.t);
    if (e.kind === "sprint.wrap" && (out.wrap === undefined || at < out.wrap)) out.wrap = at;
    if (e.kind === "row.pull" && e.from !== undefined) out.from.set(e.row, { from: e.from, pts: e.pts });
    if (e.kind === "row.stage" && e.stage === "merged") out.merged.add(e.row);
    if (e.kind === "row.stage" && (e.stage === "merged" || (e.stage === "closed" && e.pr === undefined)) && !out.done.has(`${e.row} ${e.stage}`)) out.done.set(`${e.row} ${e.stage}`, at);
  }
  return out;
}
const beforeWrap = (at: number, wrap?: number) => wrap === undefined || at < wrap;

/** Whether the packet's section of `row` has a `Done:` line that ends `closed` or `posted`. */
function endsClosed(packet: string, row: string): boolean {
  if (!existsSync(packet)) return false;
  const section = readFileSync(packet, "utf8").split(/^## /m).find((s) => s.startsWith("Row ") && s.split(/\s+/, 2)[1] === row);
  const end = doneEnd(section?.match(/^Done:(.*)$/m)?.[1] ?? "");
  return end === "closed" || end === "posted";
}

/**
 * `closedRows`: rows whose `Done:` ends `closed` or `posted`; only they count a `closed` row.stage
 * event with no PR, and only one before the packet's wrap. `handedRows`: rows whose `Done:` ends `handed`; the
 * first `handed` line before the wrap counts them.
 */
export function countPoints(teamDir: string, key: string, rows: PlannedRowPts[], closedRows: Set<string> = new Set(), handedRows: Set<string> = new Set()): PointsReport {
  const myDir = join(teamDir, "packets", key);
  const mine = readApproved(join(myDir, "approved.tsv"), isPlanRow(myDir)).entries;
  const prior = earlierDone(teamDir, key);
  const pts = new Map(rows.map((r) => [r.id, r.pts]));
  const root = join(teamDir, "packets"), own = pullsOf(teamDir, key);
  // a row this sprint pulled counts with the pull's points, until this sprint's wrap.
  const ptsOf = (row: string) => pts.get(row) ?? own.from.get(row)?.pts;
  const rep: PointsReport = { total: 0, by: { merged: 0, closed: 0, handed: 0 }, counted: [], pending: [], earlier: [], duplicates: [] };
  const items: { e: Entry; p?: number; pulled: boolean }[] = [...mine.values()].map((e) => ({ e, p: ptsOf(e.row), pulled: false }));
  for (const [row, { from, pts: p }] of own.from) {
    const dir = join(teamDir, "packets", from);
    for (const e of readApproved(join(dir, "approved.tsv"), isPlanRow(dir)).entries.values())
      if (e.row === row && !Number.isNaN(e.at) && beforeWrap(e.at, own.wrap)) items.push({ e, p, pulled: true });
  }
  // a row merged where the door never saw it (the owner merged it, or it merged after the packet it
  // came from wrapped) or a plan row that posted has only a merged or closed `row.stage` event here. That
  // event opens the entry, or dates the merge of an entry the door only approved; a closed event with a PR is no merge.
  const byRow = new Map(items.map(({ e }) => [e.row, e]));
  for (const ev of read(join(myDir, "events.jsonl")).events) {
    if (ev.kind !== "row.stage") continue;
    const early = beforeWrap(Date.parse(ev.t), own.wrap), pull = pts.has(ev.row) ? undefined : own.from.get(ev.row);
    const closes = () => closedRows.has(ev.row) || (pull !== undefined && endsClosed(join(root, pull.from, "packet.md"), ev.row));
    if (!(ev.stage === "merged" || (ev.stage === "closed" && ev.pr === undefined && early && closes()))) continue;
    if (pull && !early) continue; // counts in the packet it was pulled from
    const cur = byRow.get(ev.row);
    if (cur && !Number.isNaN(cur.at)) continue;
    // A handed row another packet owns (a spillover re-hand that the owner then merged) stays handed here, 0 points.
    if (cur) { if (ptsOf(ev.row) !== undefined) { cur.at = Date.parse(ev.t); cur.last = ev.stage; } continue; }
    if (ptsOf(ev.row) === undefined) continue; // a row another packet owns (the owner merged a handed row) is no row of this one
    const e: Entry = { repo: "-", pr: String(ev.pr ?? "-"), row: ev.row, at: Date.parse(ev.t), last: ev.stage };
    byRow.set(ev.row, e);
    items.push({ e, p: ptsOf(ev.row), pulled: pull !== undefined });
  }
  // a row whose Done: says `handed` is done when the hand lands (before the wrap), not when the owner merges.
  for (const { e } of items)
    if (handedRows.has(e.row) && e.handed !== undefined && beforeWrap(e.handed, own.wrap)) { e.at = e.handed; e.last = "handed"; }
  // Rows another sprint of the team pulled out of this packet, keyed by row.
  const away = new Map<string, { packet: string; pulls: Pulls }>();
  const later = new Map<string, string>(); // row -> a later packet of the team whose events record its merge
  for (const dir of existsSync(root) ? readdirSync(root).sort() : []) {
    if (dir === key) continue;
    const p = pullsOf(teamDir, dir);
    for (const [row, { from }] of p.from) if (from === key) away.set(row, { packet: dir, pulls: p });
    if (dir > key) for (const row of p.merged) later.set(row, dir);
  }
  const seenRow = new Set<string>();
  const order = (e: Entry) => (Number.isNaN(e.at) ? Infinity : e.at);
  for (const { e, p, pulled } of items.sort((a, b) => order(a.e) - order(b.e))) {
    // a row an earlier sprint handed to the owner is listed with 0 points, never an error.
    if (p === undefined && e.last === "handed") { rep.pending.push({ class: "handed", row: e.row, pts: 0, repo: e.repo, pr: e.pr }); continue; }
    if (p === undefined) throw new Error(`approved.tsv row ${e.row} (${e.repo} ${e.pr}) is not a row of the packet`);
    if (Number.isNaN(e.at)) {
      rep.pending.push({ class: e.last === "handed" ? "handed" : "approved-unmerged", row: e.row, pts: p, repo: e.repo, pr: e.pr });
      continue;
    }
    const gone = pulled ? undefined : away.get(e.row);
    // Done there before its wrap, by this entry's time or by its own event (this packet logged the same end again).
    if (gone && (beforeWrap(e.at, gone.pulls.wrap) || beforeWrap(gone.pulls.done.get(`${e.row} ${e.last}`) ?? Infinity, gone.pulls.wrap ?? Infinity))) {
      rep.earlier.push({ row: e.row, pts: p, repo: e.repo, pr: e.pr, packet: gone.packet });
      continue;
    }
    // Merged after this packet's wrap and recorded by a later packet: it counts there, once.
    const late = !pulled && e.repo !== "-" && own.wrap !== undefined && e.at >= own.wrap ? later.get(e.row) : undefined;
    if (late) {
      rep.earlier.push({ row: e.row, pts: p, repo: e.repo, pr: e.pr, packet: late });
      continue;
    }
    // An event entry has no repo: match the PR number, and a merge after that packet's wrap is not earlier.
    const before = e.repo === "-" ? [...prior].find(([k]) => k.endsWith(` ${e.pr} ${e.row}`))?.[1] : prior.get(`${e.repo} ${e.pr} ${e.row}`);
    if (before && before.at < e.at && (e.repo !== "-" || beforeWrap(before.at, pullsOf(teamDir, before.packet).wrap))) {
      rep.earlier.push({ row: e.row, pts: p, repo: e.repo, pr: e.pr, packet: before.packet });
      continue;
    }
    if (seenRow.has(e.row)) { rep.duplicates.push({ row: e.row, repo: e.repo, pr: e.pr }); continue; }
    seenRow.add(e.row);
    const cls: Counted = e.last === "closed" ? "closed" : e.last === "handed" ? "handed" : "merged";
    rep.counted.push({ class: cls, row: e.row, pts: p, repo: e.repo, pr: e.pr });
    rep.by[cls] += p;
    rep.total += p;
  }
  return rep;
}

export function render(rep: PointsReport): string[] {
  const sum = (xs: { pts: number }[]) => xs.reduce((s, e) => s + e.pts, 0);
  const out = [
    `points: ${rep.total} in the sprint where the PR merges, each row counted once (merged ${rep.by.merged}, closed ${rep.by.closed}${rep.by.handed ? `, handed ${rep.by.handed}` : ""}); ` +
      `not merged yet, not added: ${sum(rep.pending)}; merged in an earlier sprint, not added: ${sum(rep.earlier)}`,
  ];
  for (const c of ["merged", "closed", "handed"] as const)
    for (const e of rep.counted.filter((x) => x.class === c)) out.push(`points ${c} row ${e.row} ${e.pts} ${e.repo} ${e.pr}`);
  for (const e of rep.pending) out.push(`points ${e.class} row ${e.row} ${e.pts} ${e.repo} ${e.pr} not merged, not added`);
  for (const e of rep.earlier) out.push(`points earlier row ${e.row} ${e.pts} ${e.repo} ${e.pr} merged in ${e.packet}`);
  for (const d of rep.duplicates) out.push(`points duplicate row ${d.row} ${d.repo} ${d.pr} (row already counted)`);
  return out;
}
