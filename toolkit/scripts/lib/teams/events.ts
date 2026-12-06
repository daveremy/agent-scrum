// Sprint events: the structured record a dev team appends while it runs a sprint.
// One JSON object per line in logs/teams/<team>/packets/<sprint>/events.jsonl. run.md stays the
// prose record for people; readers that decide or display anything read this file instead.
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import { ROW_ID } from "./row-id.ts";
import { roles } from "./roles.ts";

export const VERSION = 1;

// `out`: a row taken out of the sprint backlog by a product owner decision (the note names it); final until a later stage event.
export const STAGES = ["leg", "seat", "fix", "ci", "merged", "closed", "blocked", "out"] as const;
export type Stage = (typeof STAGES)[number];

// What a waiting row waits on. The radiator gives each its own age limit.
export const WAITS = ["ci", "merge", "seat", "owner", "batch", "runner"] as const;
export type WaitOn = (typeof WAITS)[number];

export interface PlannedRow { id: string; title: string; pts: number; overflow: boolean; issue?: string }

interface Base { v: 1; t: string; team: string; sprint: string }
export type SprintEvent = Base & (
  | { kind: "sprint.start"; name: string; title?: string; goal: string; end: string; committed: number; rows: PlannedRow[] }
  | { kind: "row.pull"; row: string; pts: number; from?: string }
  | { kind: "row.stage"; row: string; stage: Stage; pr?: number; sha?: string; seat?: string; verdict?: "APPROVE" | "BLOCK"; round?: number; note?: string }
  | { kind: "row.wait"; row: string; on: WaitOn; detail?: string }
  | { kind: "agents"; running: number; opus: number }
  | { kind: "sprint.wrap"; merged: number; carried: number }
);
export type Kind = SprintEvent["kind"];

const TEAM = /^[a-z][a-z0-9-]*$/;
const fail = (m: string): never => { throw new Error(m); };
const isInt = (x: unknown, min = 0) => Number.isInteger(x) && (x as number) >= min;
const isStr = (x: unknown) => typeof x === "string" && x.length > 0;

// Throws with a reason on any event that does not match the schema.
export function validate(e: unknown): SprintEvent {
  if (typeof e !== "object" || e === null) fail("event is not an object");
  const o = e as Record<string, unknown>;
  if (o.v !== VERSION) fail(`v must be ${VERSION}`);
  if (!isStr(o.t) || Number.isNaN(Date.parse(o.t as string))) fail("t must be an ISO time");
  if (!isStr(o.team) || !TEAM.test(o.team as string)) fail("team must be a team instance name");
  if (!isStr(o.sprint) || !(o.sprint as string).startsWith(`${o.team}-`)) fail("sprint must start with the team name");
  const row = () => { if (!isStr(o.row) || !ROW_ID.test(o.row as string)) fail(`row must be a story id like tl381, got ${JSON.stringify(o.row)}`); };
  switch (o.kind) {
    case "sprint.start": {
      if (!isStr(o.name)) fail("name required");
      if (o.title !== undefined && typeof o.title !== "string") fail("title must be a string when present");
      if (typeof o.goal !== "string") fail("goal must be a string");
      if (!isStr(o.end) || Number.isNaN(Date.parse(o.end as string))) fail("end must be an ISO time");
      if (!isInt(o.committed)) fail("committed must be a whole number");
      if (!Array.isArray(o.rows)) fail("rows must be an array");
      for (const r of o.rows as Record<string, unknown>[]) {
        if (!isStr(r.id) || !ROW_ID.test(r.id as string)) fail(`rows[].id must be a story id like tl381, got ${JSON.stringify(r.id)}`);
        if (typeof r.title !== "string") fail("rows[].title must be a string");
        if (!isInt(r.pts, 1)) fail("rows[].pts must be 1 or more");
        if (typeof r.overflow !== "boolean") fail("rows[].overflow must be true or false");
        if (r.issue !== undefined && !/^[a-z]{2,4}#\d+$/.test(String(r.issue))) fail("rows[].issue must look like ab#381");
      }
      break;
    }
    case "row.pull":
      row();
      if (!isInt(o.pts)) fail("pts must be 0 or more"); // 0: a plan-only row, whose output is a posted plan
      // from: the packet the row was pulled out of; its points then count in this sprint.
      if (o.from !== undefined && (!isStr(o.from) || !/^[a-z0-9-]+$/.test(o.from as string) ||
        !(o.from as string).startsWith(`${o.team}-`) || o.from === o.sprint)) fail("from must be another packet of the team");
      break;
    case "row.stage":
      row();
      if (!STAGES.includes(o.stage as Stage)) fail(`stage must be one of ${STAGES.join(", ")}`);
      if (o.pr !== undefined && !isInt(o.pr, 1)) fail("pr must be a PR number");
      if (o.sha !== undefined && !/^[0-9a-f]{7,40}$/.test(String(o.sha))) fail("sha must be hex");
      if (o.verdict !== undefined && o.verdict !== "APPROVE" && o.verdict !== "BLOCK") fail("verdict must be APPROVE or BLOCK");
      if (o.round !== undefined && !isInt(o.round, 1)) fail("round must be 1 or more");
      break;
    case "row.wait": {
      row();
      const on = o.on === roles.owner ? "owner" : o.on;
      if (!WAITS.includes(on as WaitOn)) fail(`on must be one of ${WAITS.join(", ")}`);
      if (o.detail !== undefined && typeof o.detail !== "string") fail("detail must be a string when present");
      return { ...o, on } as unknown as SprintEvent;
    }
    case "agents": if (!isInt(o.running) || !isInt(o.opus)) fail("running and opus must be whole numbers"); break;
    case "sprint.wrap": if (!isInt(o.merged) || !isInt(o.carried)) fail("merged and carried must be whole numbers"); break;
    default: fail(`unknown kind ${String(o.kind)}`);
  }
  return o as unknown as SprintEvent;
}

// Appends one validated event as one line. A single write() of a short line is atomic for
// O_APPEND on a local filesystem, so concurrent writers do not interleave.
export function append(file: string, e: unknown): SprintEvent {
  const ev = validate(e);
  mkdirSync(dirname(file), { recursive: true });
  appendFileSync(file, JSON.stringify(ev) + "\n", { flag: "a" });
  return ev;
}

// Reads every valid event; a bad line is reported, not fatal, so one broken write cannot
// blank the radiator. firstError names the first refused line and why ("line 3: ..."), so a
// reader that cannot use the file can say what is wrong with it.
export function read(file: string): { events: SprintEvent[]; bad: number; firstError?: string } {
  if (!existsSync(file)) return { events: [], bad: 0 };
  const events: SprintEvent[] = [];
  let bad = 0;
  let firstError: string | undefined;
  readFileSync(file, "utf8").split("\n").forEach((line, i) => {
    if (!line.trim()) return;
    try { events.push(validate(JSON.parse(line))); } catch (e) {
      bad++;
      firstError ??= `line ${i + 1}: ${(e as Error).message}`;
    }
  });
  return firstError === undefined ? { events, bad } : { events, bad, firstError };
}
