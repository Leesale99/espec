/**
 * The spawn environment shared by the Git helpers (MVP.md §7): every ambient
 * `GIT_*` var is removed, so only values a helper sets explicitly can influence
 * a Git result. `capture.ts` needs it for a reproducible commit OID and
 * `verify.ts` needs it so `ls-tree`/`hash-object` read the intended repository.
 *
 * Git mechanics only: no workflow, operations, or app imports (dependency rule 2).
 */
export function cleanGitEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (key.startsWith("GIT_")) continue;
    env[key] = value;
  }
  return env;
}
