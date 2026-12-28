import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRunDir, runPaths, writePhase, type RunPaths } from "../src/layout";
import { readStatus, renderStatus } from "../src/status";
import { watchMain, watchVerb } from "../src/verbs/watch";

let home: string;
const env = () => ({ MUSTER_HOME: home, HOME: home });

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "muster-watch-"));
});

afterEach(() => {
  rmSync(home, { recursive: true, force: true });
});

function makeRun(name = "w1"): RunPaths {
  const p = runPaths(name, env());
  createRunDir(p);
  writeFileSync(p.meta, JSON.stringify({ name }));
  return p;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function watchInBackground(name: string, intervalMs: number) {
  const lines: string[] = [];
  let settled: { exitCode: number; stderr: string } | undefined;
  const done = watchVerb(name, env(), { intervalMs, write: (l) => lines.push(l) }).then((r) => {
    settled = r;
    return r;
  });
  return { lines, done, settled: () => settled };
}

describe("WatchCommand", () => {
  test("T1: a running phase prints one state=running line and keeps watching", async () => {
    const p = makeRun();
    writePhase(p, { phase: "running", pid: process.pid });
    const w = watchInBackground("w1", 50);
    await sleep(300);
    expect(w.settled()).toBeUndefined();
    expect(w.lines).toEqual(["w1 state=running"]);
    writeFileSync(p.report, "DONE\nok");
    writePhase(p, { fetched: true });
    await w.done;
  });

  test("T2: a new QUESTION-1 prints state=question question=1 and exits 0 within 1 s", async () => {
    const p = makeRun();
    writePhase(p, { phase: "running", pid: process.pid });
    const w = watchInBackground("w1", 50);
    await sleep(100);
    writeFileSync(p.question(1), JSON.stringify({ paths: ["src/a.ts"] }));
    const started = Date.now();
    const result = await w.done;
    expect(Date.now() - started).toBeLessThan(1000);
    expect(result.exitCode).toBe(0);
    expect(w.lines.at(-1)).toBe("w1 state=question question=1 paths=src/a.ts");
  });

  test("T3: a run already done prints one line and exits immediately", async () => {
    const p = makeRun();
    writePhase(p, { phase: "exited", pid: process.pid, stopReason: "end_turn", fetched: true });
    writeFileSync(p.report, "DONE\nok");
    const result = await watchVerb("w1", env(), { intervalMs: 2000, write: () => {} });
    const lines: string[] = [];
    const again = await watchVerb("w1", env(), { intervalMs: 2000, write: (l) => lines.push(l) });
    expect(result.exitCode).toBe(0);
    expect(again.exitCode).toBe(0);
    expect(lines).toEqual([`w1 state=done report=${p.report}`]);
  });

  test("T4: every printed line equals renderStatus(readStatus(dir)) for the same moment", async () => {
    const p = makeRun();
    writePhase(p, { phase: "running", pid: process.pid });
    const w = watchInBackground("w1", 50);
    await sleep(120);
    writeFileSync(p.question(1), JSON.stringify({ paths: [] }));
    await w.done;
    expect(w.lines[0]).toBe("w1 state=running");
    expect(w.lines.at(-1)).toBe(renderStatus(readStatus(p.runDir)));
    expect(w.lines.at(-1)).toBe("w1 state=question question=1");
  });

  test("T5: an exited client without a report reads idle and exits", async () => {
    const p = makeRun();
    writePhase(p, { phase: "exited", pid: process.pid, stopReason: "end_turn" });
    const result = await watchVerb("w1", env(), { intervalMs: 50, write: () => {} });
    expect(result.exitCode).toBe(0);
    expect(readStatus(p.runDir).state).toBe("idle");
  });

  test("T6: watching an unknown run exits 1 with 'no such run: nope'", async () => {
    const result = await watchVerb("nope", env(), { intervalMs: 50, metaWaitMs: 0, write: () => {} });
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toBe("no such run: nope\n");
  });
});

describe("WatchWaitsForTheRun", () => {
  test("W1: a run created 150 ms after watch starts, already done, exits 0 with the done line", async () => {
    const lines: string[] = [];
    const watching = watchVerb("late", env(), { intervalMs: 50, metaWaitMs: 2000, write: (l) => lines.push(l) });
    await sleep(150);
    const p = makeRun("late");
    writePhase(p, { phase: "exited", pid: process.pid, stopReason: "end_turn", fetched: true });
    writeFileSync(p.report, "DONE\nok");
    const result = await watching;
    expect(result.exitCode).toBe(0);
    expect(lines).toEqual([`late state=done report=${p.report}`]);
  });

  test("W2: a run that never appears still fails 'no such run' after the wait", async () => {
    const started = Date.now();
    const result = await watchVerb("never", env(), { intervalMs: 50, metaWaitMs: 200, write: () => {} });
    expect(Date.now() - started).toBeGreaterThanOrEqual(150);
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toBe("no such run: never\n");
  });
});

describe("WatchCommand dead client", () => {
  test("R3: a question left by a client whose pid has exited ends the watch on state=dead", async () => {
    const p = makeRun();
    writePhase(p, { phase: "running", pid: 999999 });
    writeFileSync(p.question(1), JSON.stringify({ paths: [] }));
    const w = watchInBackground("w1", 50);
    const result = await w.done;
    expect(result.exitCode).toBe(0);
    expect(w.lines.at(-1)).toBe("w1 state=dead");
  });
});

describe("WatchCommand argv", () => {
  test("R1: watchMain honours --interval-ms so a question written at 300 ms exits within 1 s", async () => {
    const p = makeRun();
    writePhase(p, { phase: "running", pid: process.pid });
    const lines: string[] = [];
    const started = Date.now();
    const done = watchMain(["w1", "--interval-ms", "50"], env(), (l) => lines.push(l));
    await sleep(300);
    writeFileSync(p.question(1), JSON.stringify({ n: 1, paths: [] }));
    const result = await done;
    expect(Date.now() - started).toBeLessThan(1000);
    expect(result.exitCode).toBe(0);
    expect(lines.at(-1)).toBe("w1 state=question question=1");
  });
});

describe("WatchCommand --interval-ms validation", () => {
  const rejected = async (args: string[]) => {
    makeRun();
    return (async () => watchMain(["w1", ...args], env(), () => {}))();
  };

  test("V1: a missing value is a UsageError naming the flag", async () => {
    await expect(rejected(["--interval-ms"])).rejects.toMatchObject({
      name: "UsageError",
      message: expect.stringContaining("--interval-ms must be a positive number"),
    });
  });

  test("V2: a non-numeric value is rejected and echoed", async () => {
    await expect(rejected(["--interval-ms", "abc"])).rejects.toMatchObject({
      name: "UsageError",
      message: expect.stringContaining('got "abc"'),
    });
  });

  test("V3: zero and negative values are rejected", async () => {
    await expect(rejected(["--interval-ms", "0"])).rejects.toMatchObject({ name: "UsageError" });
    await expect(rejected(["--interval-ms", "-5"])).rejects.toMatchObject({ name: "UsageError" });
  });

  test("V4: a value above 2147483647 is rejected and the message names the limit", async () => {
    await expect(rejected(["--interval-ms", "2147483648"])).rejects.toMatchObject({
      name: "UsageError",
      message: expect.stringContaining("2147483647"),
    });
  });

  test("V5: 250 and the 2147483647 limit are accepted", async () => {
    const p = makeRun();
    writePhase(p, { phase: "exited", fetched: true });
    writeFileSync(p.report, "DONE\nok");
    for (const v of ["250", "2147483647"]) {
      const result = await watchMain(["w1", "--interval-ms", v], env(), () => {});
      expect(result.exitCode).toBe(0);
    }
  });
});
