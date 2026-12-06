// roles.ts — who owns the merge and what a team instance is called.
// The Agent Scrum scripts read both from here, so a toolkit install names its own owner and team pattern.
// Config: AGENT_SCRUM_OWNER (default the host file's owner, else `owner`) and AGENT_SCRUM_TEAM_PREFIX (default `devteam`: instances are `devteam-<n>`).
// A set value must be a plain name; loadRoles throws on a blank or odd one and names the variable. A CLI that imports `roles` cannot run then:
// it prints that message and exits 2 (unknown, the check status contract), not 1. Loads host settings and roles on import.

import { host } from "./host.ts";

export type Env = Record<string, string | undefined>;
export type Roles = { owner: string; teamPrefix: string };

const NAME = /^[A-Za-z][A-Za-z0-9_-]*$/; // safe to paste into a RegExp source

function named(env: Env, variable: string, fallback: string): string {
  const v = env[variable];
  if (v === undefined) return fallback;
  if (!NAME.test(v)) throw new Error(`${variable}: expected a plain name (letters, digits, - and _), got ${JSON.stringify(v)}`);
  return v;
}

export function loadRoles(env: Env = process.env): Roles {
  return { owner: named(env, "AGENT_SCRUM_OWNER", host.owner), teamPrefix: named(env, "AGENT_SCRUM_TEAM_PREFIX", "devteam") };
}

function rolesOrExit(): Roles {
  try { return loadRoles(); } catch (e) {
    process.stderr.write(`${(e as Error).message}\n`);
    return process.exit(2);
  }
}

export const roles: Roles = rolesOrExit();

// `devteam-<n>`: a team instance name.
export const isTeamInstance = (s: string, r: Roles = roles): boolean => new RegExp(`^${r.teamPrefix}-\\d+$`).test(s);
// The source of a RegExp that matches a team instance name (no anchors), for patterns that embed it.
export const teamInstanceSource = (r: Roles = roles): string => `${r.teamPrefix}-\\d+`;
// The placeholder text for messages: `devteam-<n>`.
export const teamInstanceHint = (r: Roles = roles): string => `${r.teamPrefix}-<n>`;
// The first team instance, `devteam-1`.
export const firstTeam = (r: Roles = roles): string => `${r.teamPrefix}-1`;
