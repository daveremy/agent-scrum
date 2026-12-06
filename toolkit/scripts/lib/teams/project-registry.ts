// project-registry: the one interface through which Agent Scrum reads its projects.
// Two sources sit behind it: config/projects.json (loadProjects, byRepo, labelPrefix, the Project fields: forge, trackers, wip cap) and the
// REPOS from the host file (scripts/lib/teams/host.ts) (what a brief says about a repo: its local path, base branch, rules, label, merge class). Toolkit code reads both here and
// never imports lib/projects/index.ts. Each lookup takes the table as its last argument, so a test or another install passes its own.
import { host } from "./host.ts";
export { ProjectsError, byRepo, labelPrefix, loadProjects } from "../projects/index.ts";
export type { Project, WipRule } from "../projects/index.ts";

// A row's issue prefix names its entry: `prefix` when set (`ab#283`), else the key, else the name of its `issues` repo (`cd#1585`).
// `projectId` is the forge project id whose API the reads use. `issues` is the owner/name that holds its issues and their comments when not
// `full` (a repo's code and PRs are in example-org/example, its issues are in example-org/example-issues).
// `trackers` names the further trackers by key (`xy#N` is example-org/example itself); an alias (`cd`, `ef`) names the `issues` tracker.
export type Repo = { full: string; local: string; base: string; rules: string; prefix?: string; projectId?: string; klass?: string; label?: string; seats?: string; public?: boolean; issues?: string; aliases?: string[]; classes?: string[]; trackers?: Record<string, string> };
export const REPOS: Record<string, Repo> = host.repos;

export const repoFor = (prefix: string, repos: Record<string, Repo> = REPOS): [string, Repo] | undefined => Object.entries(repos).find(([k, v]) => (v.prefix ?? k) === prefix)
  ?? Object.entries(repos).find(([, v]) => v.issues?.split("/")[1] === prefix || v.aliases?.includes(prefix) || Object.hasOwn(v.trackers ?? {}, prefix));
// A repo by its key or alias (`example`, `sample`), as a scope line names it.
export const repoNamed = (name: string, repos: Record<string, Repo> = REPOS): Repo | undefined => Object.entries(repos).find(([k, v]) => k === name || v.aliases?.includes(name))?.[1];
export const issuesOf = (r: Repo): string => r.issues ?? r.full;
