#!/usr/bin/env node
// team-points.ts: print a sprint's points: points in the sprint where the PR merges, each row
// counted once (was counted at merge approval).
// Run by `team-carryover.sh --points`. The rows and their `Done:` ends come from packetRows, the parser
// the velocity reads too, so a packet has one number in both.
//
//   team-points.ts --team-dir logs/teams/<team> --packet <sprint-key>
//
// Output: see render() in scripts/lib/teams/points.ts. Exit 0 = printed; 2 = could not count
// (reason on stderr). Never a partial count.
import { join } from "node:path";
import { countPoints, render } from "./lib/teams/points.ts";
import { packetRows } from "./lib/teams/velocity.ts";

function fail(msg: string): never {
  process.stderr.write(`${msg}\n`);
  process.exit(2);
}

const args = process.argv.slice(2);
const opt = (name: string) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const teamDir = opt("--team-dir");
const packet = opt("--packet");
if (!teamDir || !packet) fail("usage: team-points.ts --team-dir <dir> --packet <sprint-key>");

try {
  const { rows, closedRows, handedRows } = packetRows(join(teamDir, "packets", packet, "packet.md"));
  for (const l of render(countPoints(teamDir, packet, rows, closedRows, handedRows))) process.stdout.write(`${l}\n`);
} catch (e) {
  fail((e as Error).message);
}
