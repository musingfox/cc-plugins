import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { seatbeltProfile } from "../src/seatbelt";

const RUNS = join(import.meta.dir, "..", ".test-runs");
let home: string;

beforeEach(() => {
  mkdirSync(RUNS, { recursive: true });
  home = realpathSync(mkdtempSync(join(RUNS, "seatbelt-")));
});

afterEach(() => rmSync(home, { recursive: true, force: true }));

// A home laid out like the real one: muster's base under ~/.cache, a run inside it, the agent's home beside.
function layout(agent: "omp" | "agy") {
  const base = join(home, ".cache", "muster");
  const run = join(base, "runs", "a1");
  for (const d of [join(run, "worktree"), join(run, "cache"), join(run, "launch"), join(home, ".omp", "agent"), join(home, ".gemini", "antigravity-cli"), join(home, ".ssh"), join(home, ".cache", "fish-init"), join(home, "elsewhere")]) {
    mkdirSync(d, { recursive: true });
  }
  writeFileSync(join(home, ".ssh", "id_test"), "secret");
  const profile = join(run, "launch", "sandbox.sb");
  writeFileSync(profile, seatbeltProfile({ agent, home, musterBase: base, worktree: join(run, "worktree"), cache: join(run, "cache") }));
  return { base, run, profile };
}

function sh(profile: string, script: string) {
  return spawnSync("sandbox-exec", ["-f", profile, "/bin/sh", "-c", script], { encoding: "utf8" });
}

describe.skipIf(process.platform !== "darwin")("SeatbeltProfile", () => {
  test("T1: the worker writes its worktree, its run cache and its agent's state", () => {
    const { run, profile } = layout("omp");
    for (const p of [join(run, "worktree", "f"), join(run, "cache", "f"), join(home, ".omp", "agent", "sessions.db")]) {
      expect(sh(profile, `touch "${p}"`).status).toBe(0);
      expect(existsSync(p)).toBe(true);
    }
  });

  test("T2: the worker writes nothing else in muster's base, the launch dir and its own phase file included", () => {
    const { base, run, profile } = layout("agy");
    for (const p of [join(run, "phase.json"), join(run, "ANSWER-1.json"), join(run, "launch", "sandbox.sb"), join(base, "runs", "b2"), join(base, "log.jsonl")]) {
      expect(sh(profile, `echo x > "${p}"`).status).not.toBe(0);
    }
    expect(existsSync(join(run, "phase.json"))).toBe(false);
  });

  test("T3: the worker cannot write ~/.cache, its agent's settings, or the other agent's state", () => {
    const { profile } = layout("agy");
    for (const p of [join(home, "elsewhere", "f"), join(home, ".omp", "agent", "f"), join(home, ".cache", "fish-init", "zoxide.fish"), join(home, ".gemini", "settings.json"), join(home, ".gemini", "antigravity-cli", "settings.json")]) {
      expect(sh(profile, `touch "${p}"`).status).not.toBe(0);
      expect(existsSync(p)).toBe(false);
    }
  });

  test("T5: the worker cannot write preferences through cfprefsd", () => {
    const { profile } = layout("agy");
    const domain = `com.muster.seatbelt-test-${process.pid}`;
    try {
      expect(sh(profile, `defaults write ${domain} k v`).status).not.toBe(0);
    } finally {
      spawnSync("defaults", ["delete", domain]);
    }
  });

  test("T6: the worker reaches no unix socket outside its agent's state, such as a Docker daemon's", async () => {
    const { profile } = layout("omp");
    const socket = join(home, "elsewhere", "d.sock");
    const server = Bun.listen({ unix: socket, socket: { data() {}, open(s: { write(data: string): number; end(): void }) { s.write("ok\n"); s.end(); } } });
    try {
      // Async: a synchronous spawn would block the server that has to answer.
      const read = async (argv: string[]) => new Response(Bun.spawn(argv, { stdout: "pipe", stdin: "ignore" }).stdout).text();
      const nc = `nc -U "${socket}"`;
      expect(await read(["/usr/bin/sandbox-exec", "-f", profile, "/bin/sh", "-c", nc])).not.toContain("ok");
      expect(await read(["/bin/sh", "-c", nc])).toContain("ok");
    } finally {
      server.stop(true);
    }
  });

  test("T4: the worker cannot read a credential store", () => {
    const { profile } = layout("omp");
    const r = sh(profile, `cat "${join(home, ".ssh", "id_test")}"`);
    expect(r.status).not.toBe(0);
    expect(r.stdout).not.toContain("secret");
  });
});
