// The config root: where the team scripts' state and checkout live, from one environment variable each with a default.
// Node 22.23. Toolkit code: it imports nothing from scripts/lib/core. No side effects on import.
//   state  runtime state outside git. Default: $HOME plus DEFAULT_STATE_DIR from legacy-env.ts. Override: AGENT_SCRUM_STATE.
//   live   the checkout whose logs/ the team scripts write, wherever the script runs from. Default: $HOME plus DEFAULT_LIVE_DIR from legacy-env.ts. Override: AGENT_SCRUM_ROOT.
//   host   host settings in this checkout. Default: config/agent-scrum-host.json. Override: AGENT_SCRUM_HOST_FILE.
// The fallback names of the state and live variables are read through legacy-env.ts; the public name wins when both are set.
// A set override must be an absolute path; a blank or relative one throws and names the public variable.
import { isAbsolute, join, resolve } from "node:path";

import { DEFAULT_STATE_DIR, DEFAULT_LIVE_DIR, envValue } from "./legacy-env.ts";
import type { Env } from "./legacy-env.ts";

export type { Env };

function override(env: Env, name: string): string | undefined {
  const value = envValue(env, name);
  if (value === undefined) return undefined;
  if (value.trim().length === 0) throw new Error(`${name}: set but blank`);
  if (!isAbsolute(value)) throw new Error(`${name}: expected an absolute path, got ${JSON.stringify(value)}`);
  return resolve(value);
}

function home(env: Env, why: string): string {
  const h = env.HOME;
  if (h === undefined || h.trim().length === 0) throw new Error(`HOME: not set, and ${why}`);
  return h;
}

export function resolveState(env: Env = process.env): string {
  return override(env, "AGENT_SCRUM_STATE") ?? join(home(env, "AGENT_SCRUM_STATE is not set: the state directory cannot be resolved"), DEFAULT_STATE_DIR);
}

export function resolveLiveRoot(env: Env = process.env): string {
  return override(env, "AGENT_SCRUM_ROOT") ?? join(home(env, "AGENT_SCRUM_ROOT is not set: the live checkout cannot be resolved"), DEFAULT_LIVE_DIR);
}

export function resolveHostFile(env: Env = process.env): string {
  return override(env, "AGENT_SCRUM_HOST_FILE") ?? join(import.meta.dirname, "..", "..", "..", "config", "agent-scrum-host.json");
}
