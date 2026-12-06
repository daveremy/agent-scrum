// One team velocity: the mean of countPoints over the last n wrapped sprints of the same
// length. countPoints is the only source, so the number equals `team-carryover.sh --points` for each
// packet. Fewer than n such sprints, or anything unreadable, throws: there is no fallback number
// (CLAUDE.md check contract, exit 2). Read by scripts/team-velocity.ts and scripts/session-plan.ts;
// the seal and `packet-lint --start` pass the number scripts/team-velocity.ts prints.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, extname, join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { read } from "./events.ts";
import { countPoints, doneEnd } from "./points.ts";
import { timeboxHours } from "../slots.ts";

const SELF = fileURLToPath(import.meta.url), PACKET_LINT = join(dirname(SELF), "..", "..", `packet-lint${extname(SELF)}`); // the sibling in the same form (.ts in a clone, .js built)
const SLACK_MS = 10 * 60_000;
export interface Velocity { value: number; window: { key: string; pts: number }[] }

/** Rows of a packet (packet-lint --parse, the one parser), and the rows whose `Done:` first word is `closed` or `posted` (no PR) and `handed`. `planRows` is `closedRows` under the name `candidates()` in planning.ts reads. */
export function packetRows(packet: string): { rows: { id: string; pts: number; repo: string }[]; closedRows: Set<string>; handedRows: Set<string>; planRows: Set<string> } {
  const r = spawnSync(process.execPath, [PACKET_LINT, "--parse", packet], { encoding: "utf8" });
  if (r.status !== 0) throw new Error(`packet parse failed for ${packet}: ${r.stderr.trim()}`);
  const rows = r.stdout.split("\n").filter((l) => l.startsWith("row\t")).map((l) => {
    const [, id, pts, repo] = l.split("\t");
    if (!Number.isFinite(Number(pts))) throw new Error(`${packet}: row ${id} has no points`);
    return { id, pts: Number(pts), repo };
  });
  const closedRows = new Set<string>(), handedRows = new Set<string>();
  let id = "";
  for (const line of readFileSync(packet, "utf8").split("\n")) {
    if (line.startsWith("## Row ")) id = line.split(/\s+/)[2];
    else if (line.startsWith("## ")) id = "";
    else if (id && line.startsWith("Done:")) {
      const end = doneEnd(line.slice("Done:".length));
      if (end === "closed" || end === "posted") closedRows.add(id);
      else if (end === "handed") handedRows.add(id);
    }
  }
  return { rows, closedRows, handedRows, planRows: closedRows };
}

/** `before`: a sprint key; only sprints that wrapped before that sprint started count (the velocity its plan could have used). */
export function teamVelocity(teamDir: string, opts: { n?: number; sprintH?: number; before?: string } = {}): Velocity {
  const n = opts.n ?? 3;
  const sprintMs = (opts.sprintH ?? timeboxHours()) * 3_600_000;
  const root = join(teamDir, "packets");
  if (!existsSync(root)) throw new Error(`no packets directory at ${root}`);
  let cutoff = Infinity;
  if (opts.before !== undefined) {
    const started = read(join(root, opts.before, "events.jsonl")).events.find((e) => e.kind === "sprint.start");
    if (!started) throw new Error(`${opts.before} has no sprint.start event; velocity before it is unknown`);
    cutoff = Date.parse(started.t);
  }
  const wrapped: { key: string; wrap: number }[] = [];
  for (const key of readdirSync(root)) {
    const { events, firstError } = read(join(root, key, "events.jsonl"));
    const wrap = events.find((e) => e.kind === "sprint.wrap");
    if (!wrap || Date.parse(wrap.t) > cutoff) continue;
    if (firstError) throw new Error(`${key}/events.jsonl: ${firstError}`);
    const start = events.find((e) => e.kind === "sprint.start");
    if (start?.kind !== "sprint.start") continue;
    if (Math.abs(Date.parse(start.end) - Date.parse(start.t) - sprintMs) <= SLACK_MS) wrapped.push({ key, wrap: Date.parse(wrap.t) });
  }
  if (wrapped.length < n) throw new Error(`${wrapped.length} wrapped sprint(s) of ${sprintMs / 3_600_000} h in ${root}; velocity needs ${n}`);
  const window = wrapped.sort((a, b) => a.wrap - b.wrap).slice(-n).map(({ key }) => {
    const { rows, closedRows, handedRows } = packetRows(join(root, key, "packet.md"));
    return { key, pts: countPoints(teamDir, key, rows, closedRows, handedRows).total };
  });
  return { value: Math.round(window.reduce((s, w) => s + w.pts, 0) / n), window };
}
