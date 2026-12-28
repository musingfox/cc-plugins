import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { UsageError } from "../src/layout";
import { runVerb } from "../src/verbs/run";

let home: string;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "muster-run-qt-"));
});

afterEach(() => {
  rmSync(home, { recursive: true, force: true });
});

describe("RunQuestionTimeoutEnv", () => {
  test("Q1: an out-of-range MUSTER_QUESTION_TIMEOUT_MS is refused with UsageError before any run dir exists", async () => {
    const env = { MUSTER_HOME: join(home, "m"), HOME: home };
    const argv = ["run", "--name", "q1", "--model", "haiku", "--repo", home, "--ticket", "do it"];
    const saved = process.env.MUSTER_QUESTION_TIMEOUT_MS;
    process.env.MUSTER_QUESTION_TIMEOUT_MS = "10000000000";
    try {
      const refused = runVerb(argv, env);
      await expect(refused).rejects.toThrow(UsageError);
      await expect(refused).rejects.toThrow("MUSTER_QUESTION_TIMEOUT_MS");
      expect(existsSync(env.MUSTER_HOME)).toBe(false);
    } finally {
      if (saved === undefined) delete process.env.MUSTER_QUESTION_TIMEOUT_MS;
      else process.env.MUSTER_QUESTION_TIMEOUT_MS = saved;
    }
  });
});
