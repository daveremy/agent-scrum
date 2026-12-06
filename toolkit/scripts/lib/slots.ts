#!/usr/bin/env node
// slots.ts: the one definition of the sprint boundary grid, with one cutover instant.
// Callers: scripts/lib/sprint-state.sh
// (sprint_state_next_boundary) and scripts/session-plan.ts (computeSprintBoundary).
//
// Before CUTOVER, boundaries are the odd MST hours every 2 h (01:00, 03:00 ... 23:00). From
// CUTOVER on, they are every cadence_h hours (config/teams.tsv, devteam-1) on the grid anchored
// at 08:00 MST (for 3: 02, 05, 08, 11, 14, 17, 20, 23). 05:00 is on both grids. From CUTOVER2
// (2026-11-14 05:00) a sprint STARTS every cadence_h hours from 05:00 (6: 05, 11, 17, 23) and ends
// timeboxHours() (3) later; a boundary is a start or an end, so the 3 h and the 6 h cadences print
// the same eight instants. cadence_h is only read after CUTOVER2. Rollback: set a CUTOVER far out.
//
//   node scripts/lib/slots.ts --day YYYY-MM-DD   one ISO boundary per line for that MST day
//   node scripts/lib/slots.ts --next <epoch-s|ISO>   the first boundary strictly after, epoch s
//   node scripts/lib/slots.ts --next-start <epoch-s|ISO>   the first sprint START strictly after (an end is no start)
// Exit 0 = printed, 2 = bad argument or unreadable teams.tsv (nothing printed).
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { isDirectRun } from "./direct-run.ts";

export const CUTOVER = Date.parse("2026-11-02T05:00:00-07:00");
export const CUTOVER2 = Date.parse("2026-11-14T05:00:00-07:00");
const HOUR = 3_600_000;
const OFFSET = -7 * HOUR; // MST, no DST (Arizona)
const ANCHOR_HOUR = 5; // a sprint start; 5 = 8 mod 3, so the 3 h grid from CUTOVER is unchanged
const TEAMS = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "config", "teams.tsv");

export function cadenceHours(team = "devteam-1", file = TEAMS): number {
  const lines = readFileSync(file, "utf8").split("\n");
  const col = (lines.find((l) => l.startsWith("# team\t")) ?? "").slice(2).split("\t").indexOf("cadence_h");
  const row = lines.find((l) => l.split("\t")[0] === team);
  if (col < 0 || !row) throw new Error(`${file}: no cadence_h for team ${team}`);
  const c = Number(row.split("\t")[col]);
  if (!Number.isInteger(c) || c < 1 || 24 % c !== 0) throw new Error(`${file}: ${team} cadence_h '${row.split("\t")[col]}' must divide 24`);
  return c;
}

/** A sprint's length, whatever the cadence: velocity and points per hour use it, not cadenceHours(). */
export function timeboxHours(): number {
  return 3;
}

// First boundary strictly after t (epoch ms): the next sprint start or end. Local hour count h: hour of day = h mod 24.
export function nextBoundary(t: number, cadence?: number): number {
  const h = Math.floor((t + OFFSET) / HOUR);
  if (t < CUTOVER) return Math.min(((h + 1) % 2 === 1 ? h + 1 : h + 2) * HOUR - OFFSET, CUTOVER);
  const c = cadence ?? (t < CUTOVER2 ? 3 : cadenceHours());
  return Math.min(gridAfter(t, ANCHOR_HOUR, c), gridAfter(t, ANCHOR_HOUR + timeboxHours(), c));
}

function gridAfter(t: number, anchor: number, c: number): number {
  let b = Math.floor((t + OFFSET) / HOUR) + 1;
  while ((((b - anchor) % c) + c) % c !== 0) b++;
  return b * HOUR - OFFSET;
}

// First sprint START strictly after t (epoch ms). Before CUTOVER2 every boundary is a start. After it,
// an end (08:00 for a 05:00 start at cadence 6) is no start: the unstarted-sprint check needs this one.
export function nextStart(t: number, cadence?: number): number {
  return t < CUTOVER2 ? nextBoundary(t, cadence) : gridAfter(t, ANCHOR_HOUR, cadence ?? cadenceHours());
}

export function iso(t: number): string {
  return new Date(t + OFFSET).toISOString().slice(0, 19) + "-07:00";
}

export function hhmm(t: number): string {
  return iso(t).slice(11, 16);
}

export function boundariesForDay(day: string, cadence?: number): number[] {
  const start = Date.parse(`${day}T00:00:00-07:00`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || Number.isNaN(start)) throw new Error(`bad day '${day}'`);
  const out: number[] = [];
  for (let b = nextBoundary(start - 1, cadence); b < start + 24 * HOUR; b = nextBoundary(b, cadence)) out.push(b);
  return out;
}

// realpath: a caller reaching this file through a symlinked lib/ (the test mutants) passes the link
// path in argv[1], while import.meta.url is the resolved one.
if (isDirectRun(import.meta.url)) {
  const [flag, arg = ""] = process.argv.slice(2);
  try {
    if (flag === "--day") {
      console.log(boundariesForDay(arg).map(iso).join("\n"));
    } else if (flag === "--next" || flag === "--next-start") {
      const t = /^\d+$/.test(arg) ? Number(arg) * 1000 : Date.parse(arg);
      if (Number.isNaN(t) || arg === "") throw new Error(`bad time '${arg}'`);
      console.log(String((flag === "--next" ? nextBoundary(t) : nextStart(t)) / 1000));
    } else {
      throw new Error("usage: slots.ts --day YYYY-MM-DD | --next|--next-start <epoch-seconds|ISO>");
    }
  } catch (e) {
    console.error(`slots.ts: ${(e as Error).message}`);
    process.exit(2);
  }
}
