import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { runPaths } from "../src/layout";
import { readClientSpec } from "../src/session";

const RUNS = join(import.meta.dir, "..", ".test-runs");
let home: string;

beforeEach(() => {
  mkdirSync(RUNS, { recursive: true });
  home = mkdtempSync(join(RUNS, "agent-"));
});

afterEach(() => rmSync(home, { recursive: true, force: true }));

function specWith(extra: object) {
  const p = runPaths("a1", { MUSTER_HOME: home, HOME: home });
  mkdirSync(p.runDir, { recursive: true });
  writeFileSync(p.meta, JSON.stringify({ repoRoot: "/r", worktree: "/w", branch: "muster/a1", model: "grok-4.7", ...extra }));
  return readClientSpec(p);
}

describe("AgentFollowup", () => {
  test("T1: a follow-up starts the agent meta.json recorded", () => {
    expect(specWith({ agent: "grok" })?.agent).toBe("grok");
  });

  test("T2: a run recorded before meta.json carried agent ran claude", () => {
    expect(specWith({})?.agent).toBe("claude");
  });

  test("T3: omp and agy round-trip, and a value muster cannot start falls back to claude", () => {
    expect(specWith({ agent: "omp" })?.agent).toBe("omp");
    expect(specWith({ agent: "agy" })?.agent).toBe("agy");
    expect(specWith({ agent: "pi" })?.agent).toBe("claude");
  });
});
