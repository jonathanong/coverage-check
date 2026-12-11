import type { DiffLines, LcovData } from "./types.mts";

/**
 * Derives the directory prefix that a nested checkout adds to LCOV paths
 * (for example `actions/checkout` with `path: app`), by finding LCOV paths that end in a
 * changed file's repo-relative path. Returns null unless exactly one prefix explains
 * every such match, so an ambiguous layout is never guessed at. A candidate whose original
 * LCOV path is itself a file in the repository (`isRepoFile`) is a real directory, not a
 * checkout prefix, and is rejected so unrelated coverage is never credited to a new file.
 */
export function deriveNestedPrefix(
  lcov: LcovData,
  diff: DiffLines,
  isRepoFile: (path: string) => boolean = () => false,
): string | null {
  const prefixes = new Set<string>();
  const rejected = new Set<string>();
  let matchesDiff = false;
  for (const path of lcov.keys()) {
    if (diff.has(path)) matchesDiff = true;
    for (let slash = path.indexOf("/"); slash !== -1; slash = path.indexOf("/", slash + 1)) {
      if (!diff.has(path.slice(slash + 1))) continue;
      const prefix = path.slice(0, slash + 1);
      if (isRepoFile(path)) rejected.add(prefix);
      else prefixes.add(prefix);
    }
  }
  for (const prefix of rejected) prefixes.delete(prefix);
  if (matchesDiff || prefixes.size !== 1) return null;
  const prefix = [...prefixes][0]!;
  for (const path of lcov.keys()) if (path.startsWith(prefix) && isRepoFile(path)) return null;
  return prefix;
}

/**
 * Returns a copy of `lcov` with `prefix` removed from every path that starts with it,
 * except paths for which `keep` is true (genuine repository files).
 */
export function stripLcovPrefix(
  lcov: LcovData,
  prefix: string,
  keep: (path: string) => boolean = () => false,
): LcovData {
  const result: LcovData = new Map();
  for (const [path, lines] of lcov) {
    const key = path.startsWith(prefix) && !keep(path) ? path.slice(prefix.length) : path;
    const target = result.get(key);
    if (target === undefined) {
      result.set(key, new Map(lines));
      continue;
    }
    for (const [line, hits] of lines) target.set(line, (target.get(line) ?? 0) + hits);
  }
  return result;
}

/** Names LCOV path prefixes that would map the missing files, to point at `--strip-prefix`. */
export function unmatchedPrefixHint(
  lcov: LcovData,
  missingFiles: string[],
  isRepoFile: (path: string) => boolean = () => false,
): string {
  const prefixes = new Set<string>();
  for (const path of lcov.keys()) {
    for (const file of missingFiles) {
      if (path.endsWith(`/${file}`) && !isRepoFile(path)) {
        prefixes.add(path.slice(0, path.length - file.length));
      }
    }
  }
  if (prefixes.size > 0) {
    return `LCOV records end with these files under prefix ${[...prefixes].map((p) => `'${p}'`).join(", ")}; if it is a checkout directory (not a path in the repository), pass --strip-prefix for it.`;
  }
  const samples = [...lcov.keys()].slice(0, 3).map((p) => `'${p}'`);
  return samples.length === 0
    ? "no LCOV records were loaded."
    : `LCOV paths look like ${samples.join(", ")}; if the checkout sits in a subdirectory, pass --strip-prefix for it.`;
}
