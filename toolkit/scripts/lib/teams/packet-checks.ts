// packet-checks.ts — two packet parse rules that packet-lint.ts calls.
// Node 22 (types stripped natively). No side effects on import, no network.
//
// 1. Known seats. The merge door (scripts/team-merge.sh) takes the row's seats from
//    `packet-lint.ts --parse` and, for each one, looks in receipts/<row>/REVIEW.md for a
//    `seat-verdict … seat=<name> …` line whose lowercased <name> equals the seat. A parsed seat that
//    is no seat name (a `;` inside a parenthesis cut the Seats: line, so the seat read
//    `grok (a read-only check with tests`) passes the parse and then blocks the merge, because no
//    verdict can ever carry that name. The seats the door can match are the engine tokens
//    (lib/packet.ts ENGINE_TOKENS, the one list item 3 already reads) plus the review-only seats.
//
// 2. Ruled pulls. A receipts/<id>/ directory whose id is no row of the packet is a
//    row pulled into the sprint by a ruling. It is listed as a ruled pull, with its points from the
//    last `row.pull` event for that row in the packet's events.jsonl (null when there is none),
//    never a parse failure.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ENGINE_TOKENS, engineToken } from "../packet.ts";
import { namedPaths } from "./row-paths.ts";
export { mergedBefore } from "./points.ts"; // item 11's start check, imported there with the other packet-checks

// A PR finish and its implementation-shaped Stop rule must agree.
export function finishStopFindings(finish: string, done: string, stop: string): string[] {
  const out: string[] = [];
  const noPr = /\bno PR\b/i.test(finish);
  const draftPr = /\bdraft PR\b/i.test(finish) && !noPr;
  const planDone = /plan posted/i.test(done);
  const planStop = /^\s*(?:the smallest change that does this is:\s*)?(?:0|zero) code and (?:0|zero) test lines,?\s+(?:then\s+)?one comment/i.test(stop);
  const newPaths = namedPaths(stop).filter((p) => p.isNew);
  if (noPr || planDone) {
    for (const { path } of newPaths) out.push(`${noPr ? "Finish line says no PR" : "Done says plan posted"}, but Stop rule names new path ${path}`);
  }
  if (draftPr && (planDone || planStop)) {
    out.push(`Finish line says draft PR, but ${planDone ? "Done says plan posted" : "Stop rule opens with 0 code and 0 test lines"}`);
  }
  return out;
}

// Seats that review and never implement, so they are not engine tokens.
const REVIEW_ONLY_SEATS = ["argon", "codex"];
export const KNOWN_SEATS: readonly string[] = [...ENGINE_TOKENS, ...REVIEW_ONLY_SEATS];

// The finding for each parsed seat the door cannot match, in Seats: order; empty when all are known.
export function unknownSeatFindings(seats: string[]): string[] {
  return seats
    .filter((s) => !KNOWN_SEATS.includes(s))
    .map((s) => `Seats: names "${s}", which is no known seat (${KNOWN_SEATS.join(", ")}); ` +
      `team-merge.sh matches seat=<name> on each seat-verdict line, so no verdict could approve it`);
}

export interface RuledPull { id: string; pts: number | null }

// The ruled pulls among receipt directory ids: every id that is not a row id, with its points from
// <packetDir>/events.jsonl. A missing events.jsonl means no points are known; an events.jsonl that
// exists and cannot be read throws. A line that is not JSON, or not a row.pull with integer pts, is
// skipped (events.ts validates the log; this reader only looks up points).
export function ruledPulls(packetDir: string, rowIds: Set<string>, receiptIds: string[]): RuledPull[] {
  const ids = receiptIds.filter((id) => !rowIds.has(id)).sort();
  if (ids.length === 0) return [];
  const pts = new Map<string, number>();
  const path = join(packetDir, "events.jsonl");
  let text = "";
  try {
    text = readFileSync(path, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw new Error(`cannot read ${path}: ${(e as Error).message}`);
  }
  for (const line of text.split("\n")) {
    if (line.trim() === "") continue;
    let o: unknown;
    try { o = JSON.parse(line); } catch { continue; }
    if (typeof o !== "object" || o === null) continue;
    const ev = o as Record<string, unknown>;
    if (ev.kind === "row.pull" && typeof ev.row === "string" && Number.isInteger(ev.pts)) pts.set(ev.row, ev.pts as number);
  }
  return ids.map((id) => ({ id, pts: pts.get(id) ?? null }));
}

// The --parse line for ruled pulls: `pulls\t<id> (<pts|unknown>), …`, or null when there are none.
export function pullsLine(pulls: RuledPull[]): string | null {
  if (pulls.length === 0) return null;
  return `pulls\t${pulls.map((p) => `${p.id} (${p.pts ?? "unknown"})`).join(", ")}`;
}

// A packet Engine: line that names a Claude engine as the implementer contradicts a Codex implementer (I:A, I:c) in the brief's pasted route.
export function engineRouteFindings(engine: string | null, brief: string): string[] {
  const route = brief.split("\n").find((l) => l.startsWith("## Route: "));
  const seat = route?.match(/\bI:([A-Za-z])\b/)?.[1];
  const eng = engine === null ? "" : engineToken(engine);
  if ((seat !== "A" && seat !== "c") || !["opus", "sonnet", "fable"].includes(eng)) return [];
  return [`Engine: names ${eng} as the implementer but the brief's route has implementer I:${seat}; Codex writes the implementation`];
}
