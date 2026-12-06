// projects/index.ts — typed project registry (moved under lib/projects/).
// No side effects on import.
// Node 22.23 (types stripped natively). Zero dependencies, no network.
// Usage: import { loadProjects, byRepo, fieldValue } from "./lib/projects/index.ts";
// Errors carry exit codes: 1 = not found; 2 = missing/invalid registry or host file.

import { readFileSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const STATUSES = ["active", "paused", "retired"] as const;

// A domain imports nothing from teams/, and the test fixtures copy teams/host.ts without this directory, so the file-path and top-level checks of teams/config-root.ts and teams/host.ts are repeated here: change one, change the other.
function hostSpellings(): string[] {
  function bad(m: string): never { throw new ProjectsError(`agent-scrum host file: ${m}`, 2); }
  const set = process.env.AGENT_SCRUM_HOST_FILE;
  if (set !== undefined && (set.trim().length === 0 || !isAbsolute(set))) bad(`AGENT_SCRUM_HOST_FILE: expected an absolute path, got ${JSON.stringify(set)}`);
  const file = set === undefined ? join(resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", ".."), "config", "agent-scrum-host.json") : resolve(set);
  let h: Record<string, unknown>;
  try { h = JSON.parse(readFileSync(file, "utf8")); } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return process.env.AGENT_SCRUM_OWNER === undefined ? [] : [process.env.AGENT_SCRUM_OWNER];
    return bad(`${file}: ${(e as Error).message}`);
  }
  if (h === null || typeof h !== "object" || Array.isArray(h)) bad(`${file}: expected a JSON object`);
  for (const [key, value] of Object.entries(h)) {
    if (!["owner", "approver", "sendScripts", "repos"].includes(key)) bad(`${file}: unknown key ${key}`);
    if ((key === "owner" || key === "approver") && !(typeof value === "string" && /^[A-Za-z][A-Za-z0-9_-]*$/.test(value))) bad(`${file}: ${key}: expected a plain name`);
  }
  return [process.env.AGENT_SCRUM_OWNER ?? h.owner, typeof h.approver === "string" ? h.approver.toLowerCase() : undefined].filter((s) => typeof s === "string");
}
let mergeValues: string[] = [];

export type Project = {
  repo: string;
  forge: string;
  id: string;
  remote: string;
  prefix: string;
  status: (typeof STATUSES)[number];
  // Roles: team, owner, approver; the configured owner's name and lowercased host approver's name are aliases.
  merge: string;
  deploys: boolean;
  seats: 1 | 2;
  checks: string[];
  gates: string;
  defaultBranch: string;
  capacityShare?: number;
  owners?: string[];
  // Merge-capacity WIP cap: which count gates a new story in this scope, and its cap.
  wip?: WipRule;
  // Where issue numbers live, when not `id`: the first tracker holds the `<prefix>#N` numbers (its key is the prefix), each
  // further tracker has a key of its own (a tracker key such as xy#N names its own issue repository).
  trackers?: Tracker[];
  // Extra short names that resolve to this project beside its first tracker's repo name (old short refs outlive a rename).
  aliases?: string[];
  // Registry metadata no reader uses yet.
  local?: string;
  wipCap?: number;
  cargoTargetDir?: string;
  // The author address a merge commit takes (merge-when-green.sh): a public repository's history carries the GitHub
  // no-reply address, never the merging account's login address.
  commitEmail?: string;
};

export type Tracker = { key: string; repo: string; visibility: "public" | "private" };

export const WIP_COUNTS = ["approved", "open"] as const;
export type WipRule = { count: (typeof WIP_COUNTS)[number]; cap: number };

function wipRule(v: unknown): v is WipRule {
  if (v === null || typeof v !== "object" || Array.isArray(v)) return false;
  const o = v as Record<string, unknown>;
  return Object.keys(o).every((k) => k === "count" || k === "cap")
    && (WIP_COUNTS as readonly unknown[]).includes(o.count)
    && Number.isInteger(o.cap) && (o.cap as number) >= 1;
}

function trackerList(v: unknown): v is Tracker[] {
  return Array.isArray(v) && v.length > 0 && v.every((t: unknown) => {
    if (t === null || typeof t !== "object" || Array.isArray(t)) return false;
    const o = t as Record<string, unknown>;
    return Object.keys(o).every((k) => k === "key" || k === "repo" || k === "visibility")
      && nonEmptyString(o.key) && /^[a-z][a-z0-9]*$/.test(o.key) && nonEmptyString(o.repo) && /^[\w.-]+\/[\w.-]+$/.test(o.repo)
      && (o.visibility === "public" || o.visibility === "private");
  });
}

export class ProjectsError extends Error {
  exitCode: 1 | 2;

  constructor(message: string, exitCode: 1 | 2) {
    super(message);
    this.name = "ProjectsError";
    this.exitCode = exitCode;
  }
}

export function labelPrefix(p: Project): string {
  return p.forge === "github" ? "merge:" : "merge::";
}

export function defaultProjectsPath(): string {
  // The checkout this file is in (scripts/lib/projects/index.ts is three directories below it), whatever the environment says.
  return join(resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", ".."), "config", "projects.json");
}

function nonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function stringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(nonEmptyString);
}

type FieldRule = {
  valid: (value: unknown) => boolean;
  expected: string;
  optional?: boolean;
};
const textRule: FieldRule = { valid: nonEmptyString, expected: "a non-empty string" };
const fields: Record<keyof Project, FieldRule> = {
  repo: textRule,
  forge: { valid: (v) => nonEmptyString(v) && /^[a-z]+$/.test(v), expected: "a lowercase forge name" },
  id: textRule,
  remote: textRule,
  prefix: {
    valid: (v) => nonEmptyString(v) && /^[a-z][a-z0-9]*$/.test(v),
    expected: "a string matching ^[a-z][a-z0-9]*$",
  },
  status: {
    valid: (v) => (STATUSES as readonly unknown[]).includes(v),
    expected: STATUSES.join("|"),
  },
  merge: {
    valid: (v) => mergeValues.includes(v as string),
    get expected() { return [...new Set(mergeValues)].join("|"); },
  },
  deploys: { valid: (v) => typeof v === "boolean", expected: "a boolean" },
  seats: { valid: (v) => v === 1 || v === 2, expected: "1 or 2" },
  checks: { valid: stringArray, expected: "an array of non-empty strings" },
  gates: textRule,
  defaultBranch: {
    valid: (v) => nonEmptyString(v) && /^[A-Za-z0-9._\/-]+$/.test(v) && !v.startsWith("-"),
    expected: "a branch name (letters, digits, . _ / -; not starting with -)",
  },
  capacityShare: {
    valid: (v) => typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= 1,
    expected: "a number in [0,1]",
    optional: true,
  },
  owners: { valid: stringArray, expected: "an array of non-empty strings", optional: true },
  wip: { valid: wipRule, expected: '{"count": "approved"|"open", "cap": a whole number of 1 or more}', optional: true },
  trackers: { valid: trackerList, expected: 'a non-empty array of {"key", "repo": "owner/name", "visibility": "public"|"private"}', optional: true },
  local: { ...textRule, optional: true },
  wipCap: { valid: (v) => Number.isInteger(v) && (v as number) >= 1, expected: "a whole number of 1 or more", optional: true },
  cargoTargetDir: { ...textRule, optional: true },
  commitEmail: { valid: (v) => typeof v === "string" && /^[^@\s]+@users\.noreply\.github\.com$/.test(v), expected: "a GitHub no-reply address", optional: true },
  aliases: { valid: stringArray, expected: "an array of non-empty strings", optional: true },
};

export function loadProjects(path: string = defaultProjectsPath()): Project[] {
  mergeValues = ["team", "owner", "approver", ...hostSpellings()];
  let source: string;
  try {
    source = readFileSync(path, "utf8");
  } catch (error) {
    throw new ProjectsError(`${path}: file: cannot read: ${(error as Error).message}`, 2);
  }
  let rows: unknown;
  try {
    rows = JSON.parse(source);
  } catch (error) {
    throw new ProjectsError(`${path}: JSON: ${(error as Error).message}`, 2);
  }
  if (!Array.isArray(rows) || rows.length === 0) {
    throw new ProjectsError(`${path}: rows: expected a non-empty array`, 2);
  }

  const repos = new Set<string>();
  const prefixes = new Set<string>();
  return rows.map((row: unknown, index: number) => {
    if (row === null || typeof row !== "object" || Array.isArray(row)) {
      throw new ProjectsError(`${path}: row ${index}: row: expected an object`, 2);
    }
    const data = row as Record<string, unknown>;
    const name = nonEmptyString(data.repo) ? data.repo : `row ${index}`;
    const fail = (message: string): never => {
      throw new ProjectsError(`${path}: ${name}: ${message}`, 2);
    };
    for (const field of Object.keys(data)) {
      if (!Object.hasOwn(fields, field)) fail(`${field}: unknown field`);
    }
    for (const [field, rule] of Object.entries(fields)) {
      if (!Object.hasOwn(data, field)) {
        if (rule.optional) continue;
        fail(`${field}: required field missing`);
      }
      if (!rule.valid(data[field])) fail(`${field}: expected ${rule.expected}`);
    }
    const p = data as Project;
    // Cross-field checks are separate so each failure names the violated rule.
    if (p.merge === "team" && p.checks.length === 0) {
      fail('merge "team" needs a non-empty checks');
    }
    if (p.deploys && p.seats !== 2) fail("deploys true needs seats 2");
    if (repos.has(p.repo)) fail(`repo: duplicate ${JSON.stringify(p.repo)}`);
    if (prefixes.has(p.prefix)) fail(`prefix: duplicate ${JSON.stringify(p.prefix)}`);
    repos.add(p.repo);
    prefixes.add(p.prefix);
    if (p.trackers && p.trackers[0].key !== p.prefix) fail("trackers: the first key must be the prefix");
    for (const t of p.trackers?.slice(1) ?? []) {
      if (prefixes.has(t.key)) fail(`trackers: key ${JSON.stringify(t.key)} is already used`);
      prefixes.add(t.key);
    }
    return p;
  });
}

export function byRepo(projects: Project[], repo: string): Project | undefined {
  return projects.find((p) => p.repo === repo);
}

export function active(projects: Project[]): Project[] {
  return projects.filter((p) => p.status === "active");
}

export function fieldValue(p: Project, field: string): string | undefined {
  if (field === "labelPrefix") return labelPrefix(p);
  if (!Object.hasOwn(fields, field) || !Object.hasOwn(p, field)) return undefined;
  const value = p[field as keyof Project];
  if (value === undefined) return undefined;
  if (Array.isArray(value) && value.every((v) => typeof v === "string")) return value.join(",");
  return typeof value === "object" ? JSON.stringify(value) : String(value);
}
