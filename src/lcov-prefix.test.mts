import { describe, expect, it } from "vitest";
import { deriveNestedPrefix, stripLcovPrefix, unmatchedPrefixHint } from "./lcov-prefix.mts";
import type { DiffLines, LcovData } from "./types.mts";

const diff: DiffLines = new Map([["src/a.ts", new Set([1])]]);
const lcovOf = (...paths: string[]): LcovData =>
  new Map(paths.map((path) => [path, new Map([[1, 1]])]));

describe("deriveNestedPrefix", () => {
  it("returns the single prefix that maps LCOV paths onto the diff", () => {
    expect(deriveNestedPrefix(lcovOf("app/src/a.ts", "app/src/b.ts"), diff)).toBe("app/");
  });

  it("returns null when a record already matches the diff", () => {
    expect(deriveNestedPrefix(lcovOf("src/a.ts", "app/src/a.ts"), diff)).toBeNull();
  });

  it("rejects a prefix whose original LCOV path is a real repository file", () => {
    const lcov = lcovOf("packages/existing/src/a.ts");
    expect(
      deriveNestedPrefix(lcov, diff, (path) => path === "packages/existing/src/a.ts"),
    ).toBeNull();
    expect(deriveNestedPrefix(lcov, diff, () => false)).toBe("packages/existing/");
  });

  it("rejects a prefix when any record under it is a real repository file", () => {
    const lcov = lcovOf("app/src/a.ts", "app/real/src/a.ts");
    const twoDiff: DiffLines = new Map([
      ["src/a.ts", new Set([1])],
      ["real/src/a.ts", new Set([1])],
    ]);
    expect(deriveNestedPrefix(lcov, twoDiff, (path) => path === "app/real/src/a.ts")).toBeNull();
  });

  it("rejects a prefix when an unchanged record under it is a real repository file", () => {
    const lcov = lcovOf("app/src/a.ts", "app/other/keep.ts");
    expect(deriveNestedPrefix(lcov, diff, (path) => path === "app/other/keep.ts")).toBeNull();
  });

  it("returns null when prefixes conflict or none match", () => {
    expect(deriveNestedPrefix(lcovOf("one/src/a.ts", "two/src/a.ts"), diff)).toBeNull();
    expect(deriveNestedPrefix(lcovOf("x/other.ts"), diff)).toBeNull();
  });
});

describe("stripLcovPrefix", () => {
  it("strips matching paths, keeps others, and sums colliding records", () => {
    const lcov: LcovData = new Map([
      ["app/a.ts", new Map([[1, 2]])],
      [
        "a.ts",
        new Map([
          [1, 3],
          [2, 1],
        ]),
      ],
      ["lib/b.ts", new Map([[1, 1]])],
    ]);
    const stripped = stripLcovPrefix(lcov, "app/");
    expect(stripped.get("a.ts")).toEqual(
      new Map([
        [1, 5],
        [2, 1],
      ]),
    );
    expect(stripped.get("lib/b.ts")).toEqual(new Map([[1, 1]]));
    expect(stripped.has("app/a.ts")).toBe(false);
    const kept = stripLcovPrefix(lcov, "app/", (path) => path === "app/a.ts");
    expect(kept.has("app/a.ts")).toBe(true);
  });
});

describe("unmatchedPrefixHint", () => {
  it("names prefixes, samples paths, or reports empty LCOV", () => {
    expect(unmatchedPrefixHint(lcovOf("app/src/a.ts"), ["src/a.ts"])).toContain("'app/'");
    expect(unmatchedPrefixHint(lcovOf("pkg/src/a.ts"), ["src/a.ts"], () => true)).toContain(
      "LCOV paths look like",
    );
    expect(unmatchedPrefixHint(lcovOf("x/y.ts"), ["src/a.ts"])).toContain("'x/y.ts'");
    expect(unmatchedPrefixHint(new Map(), ["src/a.ts"])).toContain("no LCOV records");
  });
});
