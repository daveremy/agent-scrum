// import.meta.url resolves symlinks while process.argv[1] may not.
// Compare real paths so direct runs through a symlink are recognized.
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";

export function isDirectRun(importMetaUrl: string, argv1: string | undefined = process.argv[1]): boolean {
  if (!argv1) return false;
  try {
    return realpathSync(fileURLToPath(importMetaUrl)) === realpathSync(argv1);
  } catch {
    return false;
  }
}
