import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { recordFetch } from "../src/session";
import { readPhase, runPaths, type RunPaths } from "../src/layout";
import { readStatus, renderStatus } from "../src/status";
import { git } from "./support/repo";

let home: string;
let p: RunPaths;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "uncommitted-"));
  p = runPaths("u1", { MUSTER_HOME: join(home, "m"), HOME: home });
  mkdirSync(p.worktree, { recursive: true });
  // An empty template: no hook samples to copy.
  git(p.worktree, ["init", "-q", "--template="]);
  git(p.worktree, ["config", "core.hooksPath", "/dev/null"]);
  writeFileSync(join(p.worktree, "README.md"), "one\n");
  git(p.worktree, ["add", "."]);
  git(p.worktree, ["commit", "-q", "-m", "first"]);
});

afterEach(() => rmSync(home, { recursive: true, force: true }));

const dirty = (n: number) => {
  for (let i = 0; i < n; i++) writeFileSync(join(p.worktree, `new-${i}.txt`), "x\n");
};

describe("uncommitted work", () => {
  test("two uncommitted entries are recorded and shown on a done status line", () => {
    dirty(2);
    recordFetch(p, { ok: true, sha: "abc" });
    expect(readPhase(p)?.uncommitted).toBe(2);
    writeFileSync(p.report, "DONE\nok\n");
    const line = readStatus(p.runDir);
    expect(line.state).toBe("done");
    expect(renderStatus(line)).toContain("uncommitted=2");
  });

  test("blocked and malformed lines carry it too, before exit-reason", () => {
    dirty(2);
    recordFetch(p, { ok: true, sha: "abc" }, { phase: "exited", reason: "turn-ended" });
    writeFileSync(p.report, "BLOCKED\nwhy\n");
    expect(renderStatus(readStatus(p.runDir))).toMatch(/state=blocked .*uncommitted=2 .*exit-reason=turn-ended$/);
    writeFileSync(p.report, "hello\n");
    expect(renderStatus(readStatus(p.runDir))).toMatch(/state=malformed .*uncommitted=2 .*exit-reason=turn-ended$/);
  });

  test("a clean worktree records no field and the line omits it", () => {
    recordFetch(p, { ok: true, sha: "abc" });
    expect(readPhase(p)).not.toHaveProperty("uncommitted");
    writeFileSync(p.report, "DONE\nok\n");
    expect(renderStatus(readStatus(p.runDir))).not.toContain("uncommitted=");
  });

  test("a later clean fetch removes the count an earlier turn recorded", () => {
    dirty(2);
    recordFetch(p, { ok: true, sha: "abc" });
    expect(readPhase(p)?.uncommitted).toBe(2);
    git(p.worktree, ["add", "."]);
    git(p.worktree, ["commit", "-q", "-m", "second"]);
    recordFetch(p, { ok: true, sha: "def" });
    expect(readPhase(p)).not.toHaveProperty("uncommitted");
  });

  test("a git failure records no field, clears an earlier one, and does not throw", () => {
    dirty(2);
    recordFetch(p, { ok: true, sha: "abc" });
    rmSync(p.worktree, { recursive: true, force: true });
    expect(() => recordFetch(p, { ok: true, sha: "abc" })).not.toThrow();
    expect(readPhase(p)).not.toHaveProperty("uncommitted");
  });
});
