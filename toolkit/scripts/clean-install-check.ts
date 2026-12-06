#!/usr/bin/env node
// clean-install-check.ts: the registered check `clean-install`. Logic: scripts/lib/clean-install.ts.
//   exit 0 = PASS (copied, tsc --noEmit ok, sprint lint and points tally ok, network cut), exit 1 = FAIL (tsc or a run failed,
//   or an import resolves outside the copied set: the path is printed), exit 2 = UNKNOWN (manifest or temp folder unreadable or
//   not writable, no tsc, or this host cannot cut the network).
// The tsc is $CLEAN_INSTALL_TSC, else ~/.cache/agent-scrum-tsc/node_modules/.bin/tsc (scripts/install-agent-scrum-tsc.ts).
// CLEAN_INSTALL_MANIFEST and CLEAN_INSTALL_ROOT replace config/seam-check-manifest.txt and the repo root (the self-test's fixtures).
import { join } from "node:path";
import { cleanInstall } from "./lib/clean-install.ts";

const repo = join(import.meta.dirname, "..");
try {
  const r = cleanInstall(process.env.CLEAN_INSTALL_ROOT ?? repo, process.env.CLEAN_INSTALL_MANIFEST ?? join(repo, "config/seam-check-manifest.txt"));
  console.log(r.lines.join("\n"));
  process.exit({ pass: 0, fail: 1, unknown: 2 }[r.state]);
} catch (err) {
  console.log(`clean-install: UNKNOWN: ${(err as Error).message}`);
  process.exit(2);
}
