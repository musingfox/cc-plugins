import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { linkSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRunDir, readPhase, runPaths, writeAtomic, writePhase, type RunPaths } from "../src/layout";
import { lib, missingReapSymbol, REAPER, reapResponsibleTo, recordReap, responsibleFor, settleAbandonedTurn } from "../src/reap";
import { pidAlive, readStatus, renderStatus } from "../src/status";
import { cleanVerb } from "../src/verbs/clean";
import { followupVerb } from "../src/verbs/followup";
import { watchVerb } from "../src/verbs/watch";

let home: string;
let layout: RunPaths;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "muster-reap-"));
  layout = runPaths("a1", { MUSTER_HOME: home, HOME: home });
  createRunDir(layout);
  writeAtomic(layout.meta, "{}");
});

afterEach(() => {
  rmSync(home, { recursive: true, force: true });
});

describe("Reap", () => {
  test("U1: a process that is not its own responsible process is refused as a root, so the person's processes are never reaped", () => {
    expect(responsibleFor(process.pid)).not.toBe(process.pid);
    expect(() => reapResponsibleTo(process.pid, 100)).toThrow("is not its own responsible process");
  });

  test("U8: a process list that comes back empty fails the reap, naming the cause, rather than finding nothing to end", () => {
    // proc_listallpids returns 0 when it fails; here the process is its own responsible process, as a reaper is.
    const failing = { ...lib(), listAllPids: () => 0, errno: () => 1, responsibleFor: (pid: number) => pid };
    expect(() => reapResponsibleTo(process.pid, 100, failing)).toThrow("proc_listallpids failed: returned 0, errno 1");
  });

  test("U9: a reaper that could not list processes reports orphans=unknown with the cause", () => {
    writePhase(layout, { phase: "exited", pid: process.pid, reaped: false });
    writeFileSync(layout.reap, JSON.stringify({ orphans: [], error: "proc_listallpids failed: returned 0, errno 1" }));
    recordReap(layout);
    expect(readPhase(layout)).toMatchObject({ reaped: false, reapError: "proc_listallpids failed: returned 0, errno 1" });
    expect(renderStatus(readStatus(layout.runDir))).toContain(" orphans=unknown");
  });

  test("U11: a private symbol libSystem lacks is named, not thrown; the two the reaper needs are here", () => {
    expect(missingReapSymbol(["responsibility_no_such_symbol"])).toContain("responsibility_no_such_symbol is missing from libSystem");
    expect(missingReapSymbol()).toBeUndefined();
  });

  test("U2: what outlived the reap is recorded in phase.json and shown as orphans=N, the state otherwise unchanged", () => {
    writePhase(layout, { phase: "exited", pid: process.pid, reason: "turn-ended", reaped: false });
    const before = readStatus(layout.runDir);
    writeFileSync(layout.reap, JSON.stringify({ orphans: [{ pid: 4242, command: "node server.js" }, { pid: 4243, command: "sleep 600" }] }));
    recordReap(layout);
    expect(readPhase(layout)).toMatchObject({ reaped: true, orphans: [{ pid: 4242, command: "node server.js" }, { pid: 4243, command: "sleep 600" }] });
    const after = readStatus(layout.runDir);
    expect(after).toEqual({ ...before, orphans: 2 });
    expect(renderStatus(after)).toContain(" orphans=2");
  });

  test("U3: a reap with none left records no orphans and the status line names none", () => {
    writePhase(layout, { phase: "exited", pid: process.pid, reaped: false });
    writeFileSync(layout.reap, JSON.stringify({ orphans: [] }));
    recordReap(layout);
    expect(readPhase(layout)).toMatchObject({ reaped: true });
    expect(readPhase(layout)?.orphans).toBeUndefined();
    expect(renderStatus(readStatus(layout.runDir))).not.toContain("orphans=");
  });

  test("U4: a reaper that ended without reporting is recorded as unknown", () => {
    writePhase(layout, { phase: "exited", pid: process.pid, reaped: false });
    recordReap(layout);
    expect(readPhase(layout)).toMatchObject({ reaped: false, reapError: "the reaper ended without reporting" });
    expect(renderStatus(readStatus(layout.runDir))).toContain(" orphans=unknown");
  });

  test("U5: a verb leaves the reap of a turn whose client still runs to that client", () => {
    writePhase(layout, { phase: "running", pid: process.pid, reaped: false, reaper: process.pid });
    writeFileSync(layout.reap, JSON.stringify({ orphans: [{ pid: 4242, command: "x" }] }));
    settleAbandonedTurn(layout);
    expect(readPhase(layout)?.reaped).toBe(false);
  });

  test("U6: a verb leaves a run dispatched before the reaper alone", () => {
    writePhase(layout, { phase: "running", pid: 999999 });
    settleAbandonedTurn(layout);
    expect(readPhase(layout)).toEqual({ phase: "running", pid: 999999 });
  });

  test("U7: a client that died before it started the reaper started nothing to reap", () => {
    writePhase(layout, { phase: "starting", pid: 999999, reaped: false });
    settleAbandonedTurn(layout);
    expect(readPhase(layout)?.reaped).toBe(true);
    expect(renderStatus(readStatus(layout.runDir))).not.toContain("orphans=");
  });

  // reap.json starts as a hard link to another file: a write in place would go through the link and change that
  // file, while a temp file renamed over reap.json replaces only the name. So the other file shows how it was written.
  for (const [label, args] of [
    ["once the agent has ended", (result: string) => ["--disclaim", "300", String(process.pid), result, home, "/usr/bin/true"]],
    ["when it fails", (result: string) => ["--held", "300", String(process.pid), result, home]],
  ] as const) {
    test(`U10: the reaper writes reap.json whole, by rename, ${label}`, () => {
      const other = join(home, "other.json");
      writeFileSync(other, "untouched");
      linkSync(other, layout.reap);
      const run = Bun.spawnSync([process.execPath, REAPER, ...args(layout.reap)], { cwd: home, stdio: ["ignore", "ignore", "pipe"] });
      expect(run.stderr.toString()).not.toContain("cannot write");
      expect(readFileSync(other, "utf8")).toBe("untouched");
      expect(Array.isArray(JSON.parse(readFileSync(layout.reap, "utf8")).orphans)).toBe(true);
    });
  }
});

describe("ReaperClient", () => {
  test("U12: a reaper whose client pid is not its parent ends an agent that never reads stdin and writes reap.json", async () => {
    // The client pid is not the reaper's parent, as when the client died before the reaper started watching.
    const reaper = Bun.spawn(
      [process.execPath, REAPER, "--disclaim", "300", "999999", layout.reap, home, "/bin/sleep", "600"],
      { cwd: home, stdio: ["pipe", "ignore", "ignore"] },
    );
    const exited = await Promise.race([reaper.exited, Bun.sleep(15000).then(() => "timeout" as const)]);
    if (exited === "timeout") reaper.kill("SIGKILL");
    expect(exited).not.toBe("timeout");
    expect(Array.isArray(JSON.parse(readFileSync(layout.reap, "utf8")).orphans)).toBe(true);
  }, 20000);

  // The signal lands at some point of the reaper's startup: before its handlers (it dies before it spawned the
  // agent), or after (it ends the agent). Either way no agent may be left, which is what this asserts.
  test("U13: a SIGTERM during the reaper's startup leaves no agent running", async () => {
    const marker = "600.4242";
    const reaper = Bun.spawn(
      [process.execPath, REAPER, "--disclaim", "300", String(process.pid), layout.reap, home, "/bin/sleep", marker],
      { cwd: home, stdio: ["ignore", "ignore", "ignore"] },
    );
    reaper.kill("SIGTERM");
    const exited = await Promise.race([reaper.exited, Bun.sleep(15000).then(() => "timeout" as const)]);
    if (exited === "timeout") reaper.kill("SIGKILL");
    expect(exited).not.toBe("timeout");
    const left = Bun.spawnSync(["pgrep", "-f", `sleep ${marker}`]);
    expect(left.stdout.toString().trim()).toBe("");
  }, 20000);
});

// A client that died mid-turn leaves its reaper ending the agent and what the turn started; until the reaper is
// gone the turn is still running, though the client's pid is dead.
describe("ReaperStillRunning", () => {
  let reaper: ReturnType<typeof Bun.spawn>;
  const env = () => ({ MUSTER_HOME: home, HOME: home });

  beforeEach(() => {
    reaper = Bun.spawn(["sleep", "600"], { stdio: ["ignore", "ignore", "ignore"] });
    writePhase(layout, { phase: "running", pid: 999999, reaped: false, reaper: reaper.pid });
  });

  afterEach(() => {
    reaper.kill("SIGKILL");
  });

  test("S1: clean refuses while the dead client's reaper runs, as for a turn in progress", () => {
    const r = cleanVerb("a1", env());
    expect(r.exitCode).toBe(1);
    expect(r.stderr).toContain("a turn is still running");
  });

  test("S2: followup refuses while the dead client's reaper runs, as for a running client", async () => {
    writeAtomic(layout.meta, JSON.stringify({ repoRoot: home, worktree: layout.worktree, branch: "muster/a1", model: "haiku" }));
    const r = await followupVerb("a1", "next", env());
    expect(r.exitCode).toBe(1);
    expect(r.stderr).toContain("a client is still running");
  });

  test("S3: watch waits on a dead client until its reaper is gone, then exits", async () => {
    const lines: string[] = [];
    let done = false;
    const watching = watchVerb("a1", env(), { intervalMs: 20, write: (l) => lines.push(l) }).then((r) => {
      done = true;
      return r;
    });
    await Bun.sleep(300);
    expect(done).toBe(false);
    expect(lines.at(-1)).toContain("state=dead");
    reaper.kill("SIGKILL");
    await reaper.exited;
    expect(pidAlive(reaper.pid)).toBe(false);
    expect((await watching).exitCode).toBe(0);
  });
});
