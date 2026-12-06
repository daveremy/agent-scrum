// per-frame.ts — packet-lint item 7: a row that draws per frame carries Merge: <owner>.
// A phrase in the row's Precondition or Why line says it draws per frame; `team-merge.sh --hand` refuses a row
// whose Merge line does not name the owner, so --seal refuses it first. Pure, except perFrameCli's one file read.
import { readFileSync } from "node:fs";
import { type Row, field, parsePacket } from "../packet.ts";
import { roles } from "./roles.ts";

const PER_FRAME = /drawn per frame|draws every frame|per-frame/i;

// The phrase in the row's Precondition or Why line that says it draws per frame; undefined when none.
export function perFramePhrase(row: Row): string | undefined {
  const texts = [field(row.fields, "Precondition") ?? "", ...row.lines.map((l) => /^Why:\s*(.*)/.exec(l.text)?.[1] ?? "")];
  return texts.map((t) => PER_FRAME.exec(t)?.[0]).find((p) => p !== undefined);
}

// The refusal text for a row whose Precondition or Why says it draws per frame while its Merge line does not name the owner; null otherwise.
export function perFrameProblem(row: Row, owner: string): string | null {
  if (owner === roles.owner) return null;
  const phrase = perFramePhrase(row);
  return phrase === undefined ? null : `row text says "${phrase}" but Merge: names ${owner}; a per-frame row carries Merge: ${roles.owner}`;
}

// `packet-lint.ts --per-frame <packet.md> <row>`: prints the phrase and exits 0 for a per-frame row, 2 for bad args or an unreadable packet/row, 3 when not per-frame.
export function perFrameCli(path: string | undefined, rowId: string | undefined): number {
  if (!path || !rowId) { console.error("packet-lint: --per-frame needs <packet.md> <row>"); return 2; }
  let text: string;
  try { text = readFileSync(path, "utf8"); } catch (e) { console.error(`packet-lint: cannot read ${path}: ${(e as Error).message.replace(/[\r\n]+/g, " ")}`); return 2; }
  const p = parsePacket(text);
  const row = [...p.rows, ...p.overflowRows].find((r) => r.id === rowId);
  if (!row) { console.error(`packet-lint: no row ${rowId} in ${path}`); return 2; }
  const phrase = perFramePhrase(row);
  if (phrase !== undefined) console.log(phrase);
  return phrase === undefined ? 3 : 0;
}
