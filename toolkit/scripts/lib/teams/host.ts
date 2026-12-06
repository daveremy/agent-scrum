// Host settings for the Agent Scrum toolkit, with portable defaults and strict validation. Loads on import: an unreadable or malformed file prints its problem and exits 2.
import { readFileSync } from "node:fs";
import { resolveHostFile } from "./config-root.ts";
import type { Repo } from "./project-registry.ts";

export type Host = { owner: string; approver: string; sendScripts: string[]; repos: Record<string, Repo> };
export const DEFAULT_HOST: Host = { owner: "owner", approver: "Approver", sendScripts: [], repos: { example: { full: "example-org/example", local: "~/code/example", base: "main", rules: "Read the repository's README first." } } };

const object = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const strings = (v: unknown): v is string[] => Array.isArray(v) && v.every((s) => typeof s === "string");
const required = ["full", "local", "base", "rules"];
const optional = ["prefix", "projectId", "klass", "label", "seats", "issues"];

export function loadHost(file: string = resolveHostFile()): Host {
  let text: string;
  try { text = readFileSync(file, "utf8"); } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return DEFAULT_HOST;
    throw new Error(`${file}: cannot read host settings: ${(e as Error).message}`);
  }
  let config: unknown;
  try { config = JSON.parse(text); } catch (e) { throw new Error(`${file}: invalid JSON: ${(e as Error).message}`); }
  function check(ok: boolean, problem: string): asserts ok { if (!ok) throw new Error(`${file}: ${problem}`); }
  check(object(config), "expected a JSON object");
  for (const [key, value] of Object.entries(config)) {
    check(["owner", "approver", "sendScripts", "repos"].includes(key), `unknown key ${key}`);
    if (key === "owner" || key === "approver") check(typeof value === "string" && /^[A-Za-z][A-Za-z0-9_-]*$/.test(value), `${key}: expected a plain name`);
    if (key === "sendScripts") check(strings(value) && value.every((s) => s.length > 0), "sendScripts: expected an array of non-empty strings");
    if (key !== "repos") continue;
    check(object(value) && Object.keys(value).length > 0, "repos: expected an object with at least one entry");
    for (const [name, repo] of Object.entries(value)) {
      check(object(repo), `repos.${name}: expected an object`);
      for (const field of required) check(typeof repo[field] === "string", `repos.${name}.${field}: expected a string`);
      for (const [field, v] of Object.entries(repo)) {
        check([...required, ...optional, "public", "aliases", "classes", "trackers"].includes(field), `repos.${name}: unknown key ${field}`);
        if (optional.includes(field)) check(typeof v === "string", `repos.${name}.${field}: expected a string`);
        if (field === "public") check(typeof v === "boolean", `repos.${name}.public: expected a boolean`);
        if (field === "aliases") check(strings(v), `repos.${name}.aliases: expected an array of strings`);
        if (field === "classes") check(strings(v), `repos.${name}.classes: expected an array of strings`);
        if (field === "trackers") check(object(v) && Object.values(v).every((s) => typeof s === "string"), `repos.${name}.trackers: expected an object of strings`);
      }
    }
  }
  return { ...DEFAULT_HOST, ...config } as Host;
}

export const host: Host = (() => {
  try { return loadHost(); } catch (e) {
    process.stderr.write(`${(e as Error).message}\n`);
    return process.exit(2);
  }
})();
