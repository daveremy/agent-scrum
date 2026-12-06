// seat-availability.ts — a sealed packet names only seats that can run.
// Node 22 (types stripped natively). No side effects on import.
//
// packet-lint.ts --seal reads the same engine-availability ledger session-plan.ts reads
// (`engine-availability.sh status --json`; SESSION_PLAN_AVAILABILITY_SCRIPT swaps the script) and refuses a
// Seats: entry the ledger reports walled, naming the stand-in to write instead. Sonnet is never a stand-in
// (a counted seat is Opus or grok, A devteam-1-768). The ledger rule per engine follows route.ts.
import { spawnSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { resolveState } from "./config-root.ts";

export type Availability = Record<string, string>;

const SCRIPT = process.env.SESSION_PLAN_AVAILABILITY_SCRIPT || join(import.meta.dirname, "..", "..", "engine-availability.sh");
const CODEX_AUTH_DIR = process.env.SESSION_PLAN_CODEX_AUTH_DIR || join(resolveState(), "codex-auth");

// The seat to write instead, first free one wins; a seat with no entry (argon, sonnet) is never refused.
const STAND_INS: Record<string, string[]> = {
  astra: ["opus", "grok"], sol: ["opus", "grok"], codex: ["grok", "opus"], fable: ["opus", "grok"],
  grok: ["opus", "astra"], opus: ["grok", "astra"], agy: ["grok", "opus"],
};

export function readAvailability(): Availability {
  const r = spawnSync("bash", [SCRIPT, "status", "--json"], { encoding: "utf8", timeout: 30_000 });
  if (r.status !== 0) throw new Error(`${SCRIPT} status --json exited ${r.status ?? r.signal}`);
  return JSON.parse(r.stdout) as Availability;
}

function codexDown(a: Availability): boolean {
  if (a.codex === "walled") return true;
  let accounts: string[] = [];
  try { accounts = readdirSync(CODEX_AUTH_DIR).filter((f) => f.endsWith(".json")).map((f) => f.slice(0, -5)); } catch { /* none */ }
  if (accounts.length) return accounts.every((e) => a[`codex:${e}`] === "walled");
  const keys = Object.keys(a).filter((k) => k.startsWith("codex:"));
  return keys.length > 0 && keys.every((k) => a[k] === "walled");
}

export function seatWalled(seat: string, a: Availability): boolean {
  const w = (k: string): boolean => a[k] === "walled";
  switch (seat) {
    case "astra": return codexDown(a) || w("codex-model:gpt-6-astra");
    case "sol": return codexDown(a) || w("codex-model:gpt-6.1-sol");
    case "codex": return codexDown(a);
    case "grok": return w("grok");
    case "agy": return w("agy-opus");
    case "opus": return w("agy-opus") && w("claude");
    case "fable": return w("claude");
    default: return false;
  }
}

// What `--seal` reports for a row: one fail per walled seat, or one unknown when the ledger cannot be read.
// The ledger is read once per process (a lint run).
let ledger: Availability | Error | undefined;
export function sealSeatFindings(seats: string[], engine: string): { kind: "fail" | "unknown"; msg: string }[] {
  try {
    ledger ??= readAvailability();
  } catch (e) {
    ledger = e as Error;
  }
  if (ledger instanceof Error) {
    return [{ kind: "unknown", msg: `engine availability could not be read, so no Seats: line is checked: ${ledger.message}` }];
  }
  return walledSeatFindings(seats, engine, ledger).map((msg) => ({ kind: "fail", msg }));
}

// One finding per walled seat, in Seats: order; empty when every seat can run.
export function walledSeatFindings(seats: string[], engine: string, a: Availability): string[] {
  return seats.filter((s) => seatWalled(s, a)).map((s) => {
    const free = (STAND_INS[s] ?? []).find((c) => c !== engine && !seats.includes(c) && !seatWalled(c, a));
    return `Seats: names "${s}", which engine-availability reports walled; ` +
      (free ? `its stand-in is "${free}"; write it in the Seats: line and say so in the row's Seats note` : "no stand-in is free");
  });
}
