// legacy-env: the environment names of Agent Scrum, the fallback names its host reads, and the default directories under $HOME.
// No side effects on import. The export replaces the block between the markers with the public defaults (scripts/export-agent-scrum.ts).
// Later rows add their pairs to LEGACY, never a second file. The public name wins when both are set.
export type Env = Record<string, string | undefined>;

const LEGACY: Record<string, string> = {};
export const DEFAULT_STATE_DIR = ".agent-scrum";
export const DEFAULT_LIVE_DIR = "agent-scrum";

export function envValue(env: Env, publicName: string): string | undefined {
  const value = env[publicName];
  if (value !== undefined) return value;
  const legacy = LEGACY[publicName];
  return legacy === undefined ? undefined : env[legacy];
}
