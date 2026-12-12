import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FileSystemSuiteStore } from "../suite-store.mts";
import { WORKTREE_HEAD } from "../diff-parser.mts";
import { evaluateCheck } from "./check.mts";
import type { CheckArgs } from "./check.mts";

const env = Object.fromEntries(
  Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_")),
);
Object.assign(env, {
  GIT_AUTHOR_NAME: "T",
  GIT_AUTHOR_EMAIL: "t@t.com",
  GIT_COMMITTER_NAME: "T",
  GIT_COMMITTER_EMAIL: "t@t.com",
});

describe("changed executable lines with no matching LCOV record", () => {
  let tmp: string;
  let repo: string;
  let artifacts: string;
  let rules: string;
  let origCwd: string;
  let origWorkspace: string | undefined;

  const git = (...args: string[]) => execFileSync("git", args, { cwd: repo, env });
  const args = (): CheckArgs => ({
    rules,
    artifacts,
    base: "HEAD~1",
    head: "HEAD",
    pr: null,
    repo: "",
    json: null,
    stripPrefixes: [],
    store: null,
    suite: null,
  });

  beforeEach(() => {
    tmp = mkdtempSync(join(tmpdir(), "coverage-check-nested-"));
    repo = join(tmp, "repo");
    artifacts = join(tmp, "artifacts");
    mkdirSync(join(repo, "src"), { recursive: true });
    mkdirSync(artifacts);
    rules = join(tmp, "rules.yml");
    writeFileSync(rules, 'rules:\n  - paths: "src/**"\n    patch_coverage_min: 80\n');
    git("init");
    writeFileSync(join(repo, "README.md"), "init\n");
    git("add", ".");
    git("commit", "-m", "init");
    writeFileSync(join(repo, "src", "feature.ts"), "export const a = 1;\nexport const b = 2;\n");
    git("add", ".");
    git("commit", "-m", "feature");
    origCwd = process.cwd();
    origWorkspace = process.env["GITHUB_WORKSPACE"];
    process.chdir(repo);
  });

  afterEach(() => {
    process.chdir(origCwd);
    if (origWorkspace === undefined) delete process.env["GITHUB_WORKSPACE"];
    else process.env["GITHUB_WORKSPACE"] = origWorkspace;
    rmSync(tmp, { recursive: true, force: true });
  });

  it("derives the prefix of a nested checkout instead of measuring nothing", async () => {
    process.env["GITHUB_WORKSPACE"] = join(tmp, "unrelated");
    writeFileSync(
      join(artifacts, "lcov.info"),
      `SF:${join(tmp, "unrelated")}/app/src/feature.ts\nDA:1,1\nDA:2,0\nend_of_record\n`,
    );

    const evaluated = await evaluateCheck(args());

    expect(evaluated.result?.missingCoverage).toEqual([]);
    expect(evaluated.result?.buckets[0]).toMatchObject({ coverable: 2, hit: 1, passed: false });
    expect(evaluated.exitCode).toBe(1);
    expect(evaluated.warnings.join("\n")).toContain("nested checkout");
  });

  it("applies the derived prefix to the stored baseline too", async () => {
    const store = new FileSystemSuiteStore(join(tmp, "store"));
    await store.put(
      "other",
      Buffer.from("SF:app/src/feature.ts\nDA:1,1\nDA:2,1\nend_of_record\n"),
      {
        sha: "base-sha",
        branch: "main",
      },
    );
    writeFileSync(
      join(artifacts, "lcov.info"),
      "SF:app/src/feature.ts\nDA:1,1\nDA:2,1\nend_of_record\n",
    );

    writeFileSync(
      rules,
      'rules:\n  - paths: "src/**"\n    patch_coverage_min: 80\n    no_coverage_drop: true\n',
    );

    const evaluated = await evaluateCheck({ ...args(), store, suite: "current" });

    expect(evaluated.result?.missingCoverage).toEqual([]);
    expect(evaluated.exitCode).toBe(0);
    expect(evaluated.result?.drops[0]).toMatchObject({ baselinePct: 100, skipped: false });
    expect(evaluated.suiteSources.flatMap(({ lcov }) => [...lcov.keys()])).toEqual([
      "src/feature.ts",
      "src/feature.ts",
    ]);
  });

  it("does not credit another repository file's hits to a new file", async () => {
    mkdirSync(join(repo, "packages", "existing", "src"), { recursive: true });
    writeFileSync(join(repo, "packages", "existing", "src", "feature.ts"), "export const x = 1;\n");
    git("add", ".");
    git("commit", "-m", "existing");
    writeFileSync(
      join(artifacts, "lcov.info"),
      "SF:packages/existing/src/feature.ts\nDA:1,1\nend_of_record\n",
    );

    const evaluated = await evaluateCheck({ ...args(), base: "HEAD~2" });

    expect(evaluated.exitCode).toBe(1);
    expect(evaluated.result?.missingCoverage.map(({ file }) => file)).toEqual(["src/feature.ts"]);
  });

  it("derives the prefix for worktree heads and rejects real repository files there", async () => {
    writeFileSync(join(repo, "src", "extra.ts"), "export const c = 3;\n");
    mkdirSync(join(repo, "app", "src"), { recursive: true });
    writeFileSync(join(artifacts, "lcov.info"), "SF:app/src/extra.ts\nDA:1,1\nend_of_record\n");

    const nested = await evaluateCheck({ ...args(), base: "HEAD", head: WORKTREE_HEAD });
    expect(nested.result?.missingCoverage).toEqual([]);

    writeFileSync(join(repo, "app", "src", "extra.ts"), "export const real = 1;\n");
    const real = await evaluateCheck({ ...args(), base: "HEAD", head: WORKTREE_HEAD });
    expect(real.result?.missingCoverage.map(({ file }) => file)).toEqual(["src/extra.ts"]);
  });

  it.each([
    ["from a subdirectory of the repository", "app", "app"],
    ["with a non-ASCII directory name", "café", "."],
  ])("keeps a tracked repository directory (%s)", async (_label, dir, cwd) => {
    mkdirSync(join(repo, dir, "src"), { recursive: true });
    writeFileSync(join(repo, dir, "src", "feature.ts"), "export const t = 1;\n");
    git("add", ".");
    git("commit", "-m", "tracked");
    writeFileSync(
      join(repo, "src", "feature.ts"),
      "export const a = 1;\nexport const b = 2;\nexport const c = 3;\n",
    );
    git("add", ".");
    git("commit", "-m", "edit");
    writeFileSync(
      join(artifacts, "lcov.info"),
      `SF:${dir}/src/feature.ts\nDA:3,1\nend_of_record\n`,
    );
    process.chdir(join(repo, cwd));

    const evaluated = await evaluateCheck(args());

    expect(evaluated.result?.missingCoverage).toEqual([
      { file: "src/feature.ts", lines: [3], rule: "src/**" },
    ]);
    expect(evaluated.warnings.join("\n")).not.toContain("nested checkout");
    expect(evaluated.warnings.join("\n")).not.toContain(`'${dir}/'`);
    expect(evaluated.warnings.join("\n")).toContain("LCOV paths look like");
  });

  it("fails and names the prefix when two checkouts make the prefix ambiguous", async () => {
    writeFileSync(
      join(artifacts, "lcov.info"),
      "SF:one/src/feature.ts\nDA:1,1\nend_of_record\nSF:two/src/feature.ts\nDA:1,1\nend_of_record\n",
    );

    const evaluated = await evaluateCheck(args());

    expect(evaluated.exitCode).toBe(1);
    expect(evaluated.result?.passed).toBe(false);
    expect(evaluated.result?.missingCoverage).toEqual([
      { file: "src/feature.ts", lines: [1, 2], rule: "src/**" },
    ]);
    const warning = evaluated.warnings.join("\n");
    expect(warning).toContain("no LCOV record");
    expect(warning).toContain("'one/'");
    expect(warning).toContain("'two/'");
    expect(warning).toContain("--strip-prefix");
  });

  it("fails when LCOV holds only unrelated records and shows sample paths", async () => {
    writeFileSync(join(artifacts, "lcov.info"), "SF:other/thing.ts\nDA:1,1\nend_of_record\n");

    const evaluated = await evaluateCheck(args());

    expect(evaluated.exitCode).toBe(1);
    expect(evaluated.result?.missingCoverage).toHaveLength(1);
    expect(evaluated.warnings.join("\n")).toContain("'other/thing.ts'");
  });

  it("does not fail for changed files without executable lines or without a rule", async () => {
    writeFileSync(join(repo, "src", "types.ts"), "export type A = string;\n");
    writeFileSync(join(repo, "notes.md"), "docs\n");
    writeFileSync(join(repo, "src", "broken.ts"), "export const = ;\n");
    writeFileSync(
      join(artifacts, "lcov.info"),
      "SF:src/feature.ts\nDA:1,1\nDA:2,1\nend_of_record\n",
    );
    git("rm", "--cached", "-q", "src/feature.ts");
    git("add", ".");
    git("commit", "-m", "more");

    const evaluated = await evaluateCheck({ ...args(), base: "HEAD~1" });

    expect(evaluated.result?.missingCoverage).toEqual([]);
    expect(evaluated.exitCode).toBe(0);
  });
});
