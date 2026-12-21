import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { seatbeltProfile } from "../src/seatbelt";

const RUNS = join(import.meta.dir, "..", ".test-runs");
let home: string;

beforeEach(() => {
  mkdirSync(RUNS, { recursive: true });
  home = realpathSync(mkdtempSync(join(RUNS, "seatbelt-")));
});

afterEach(() => rmSync(home, { recursive: true, force: true }));

// A home laid out like the real one: muster's base under ~/.cache, a run inside it, the agent's home beside.
function layout(agent: "omp" | "agy", extraReadable: string[] = []) {
  const base = join(home, ".cache", "muster");
  const run = join(base, "runs", "a1");
  for (const d of [join(run, "worktree", ".git", "hooks"), join(run, "cache"), join(run, "launch"), join(home, ".omp", "agent"), join(home, ".gemini", "antigravity-cli"), join(home, ".ssh"), join(home, ".cache", "fish-init"), join(home, ".config", "git"), join(home, ".config", "gh"), join(home, ".config", "tool"), join(home, "bin"), join(home, "elsewhere")]) {
    mkdirSync(d, { recursive: true });
  }
  writeFileSync(join(home, ".ssh", "id_test"), "secret");
  writeFileSync(join(home, ".config", "gh", "hosts.yml"), "secret");
  writeFileSync(join(home, ".config", "tool", "settings"), "readable");
  for (const f of [join(home, "elsewhere", "notes"), join(home, ".config", "git", "config"), join(home, "bin", "tool"), join(home, ".omp", "agent", "login"), join(run, "worktree", "f")]) {
    writeFileSync(f, "readable");
  }
  const profile = join(run, "launch", "sandbox.sb");
  writeFileSync(
    profile,
    seatbeltProfile({ agent, home, musterBase: base, worktree: join(run, "worktree"), cache: join(run, "cache"), readable: [join(home, "bin"), join(home, ".config"), home, dirname(home), "/", "/private/tmp", join(home, ".cache"), join(home, ".omp", "agent"), ...extraReadable] }),
  );
  return { base, run, profile };
}

function sh(profile: string, script: string, env: Record<string, string> = {}) {
  return spawnSync("/usr/bin/sandbox-exec", ["-f", profile, "/bin/sh", "-c", `echo SANDBOXED; ${script}`], { encoding: "utf8", env: { ...process.env, ...env } });
}

// A refusal counts only once the sandboxed shell has started: a profile that fails to load also exits non-zero.
function refused(profile: string, script: string) {
  const r = sh(profile, script);
  expect(r.stdout).toContain("SANDBOXED");
  expect(r.status).not.toBe(0);
  return r;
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
      refused(profile, `echo x > "${p}"`);
    }
    expect(existsSync(join(run, "phase.json"))).toBe(false);
  });

  test("T3: the worker cannot write ~/.cache, its agent's settings, or the other agent's state", () => {
    const { profile } = layout("agy");
    for (const p of [join(home, "elsewhere", "f"), join(home, ".omp", "agent", "f"), join(home, ".cache", "fish-init", "zoxide.fish"), join(home, ".gemini", "settings.json"), join(home, ".gemini", "antigravity-cli", "settings.json")]) {
      refused(profile, `touch "${p}"`);
      expect(existsSync(p)).toBe(false);
    }
  });

  test("T5: the worker cannot write preferences through cfprefsd", () => {
    const { profile } = layout("agy");
    const domain = `com.muster.seatbelt-test-${process.pid}`;
    try {
      refused(profile, `defaults write ${domain} k v`);
    } finally {
      spawnSync("defaults", ["delete", domain]);
    }
  });

  test("T6: the worker reaches no unix socket outside its agent's state, such as a Docker daemon's", async () => {
    const { profile } = layout("omp");
    // Outside the home: a unix socket path is limited to 104 bytes, and the test home can sit deep in a checkout.
    const sockDir = mkdtempSync(join(realpathSync(tmpdir()), "sb-"));
    const socket = join(sockDir, "d.sock");
    const server = Bun.listen({ unix: socket, socket: { data() {}, open(s: { write(data: string): number; end(): void }) { s.write("ok\n"); s.end(); } } });
    try {
      // Async: a synchronous spawn would block the server that has to answer.
      const read = async (argv: string[]) => new Response(Bun.spawn(argv, { stdout: "pipe", stdin: "ignore" }).stdout).text();
      const nc = `nc -U "${socket}"`;
      const inside = await read(["/usr/bin/sandbox-exec", "-f", profile, "/bin/sh", "-c", `echo SANDBOXED; ${nc}`]);
      expect(inside).toContain("SANDBOXED");
      expect(inside).not.toContain("ok");
      expect(await read(["/bin/sh", "-c", nc])).toContain("ok");
    } finally {
      server.stop(true);
      rmSync(sockDir, { recursive: true, force: true });
    }
  });

  test("T10: the worker reads no other process's arguments or environment", async () => {
    const { profile } = layout("omp");
    const other = Bun.spawn(["/bin/sleep", "30"], { env: { ...process.env, MUSTER_SEATBELT_MARKER: "marker-123" } });
    const script = [
      "import ctypes, sys",
      "libc = ctypes.CDLL(None)",
      "mib = (ctypes.c_int * 3)(1, 49, int(sys.argv[1]))",
      "buf = ctypes.create_string_buffer(65536); size = ctypes.c_size_t(65536)",
      "libc.sysctl(mib, 3, buf, ctypes.byref(size), None, 0)",
      "print('LEAK' if b'/bin/sleep' in buf.raw[:size.value] else 'none')",
    ].join("\n");
    try {
      expect(spawnSync("python3", ["-c", script, String(other.pid)], { encoding: "utf8" }).stdout).toContain("LEAK");
      const r = sh(profile, `python3 -c "$SCRIPT" ${other.pid}`, { SCRIPT: script });
      expect(r.stdout).toContain("none");
    } finally {
      other.kill();
    }
  });

  test("T11: the worker cannot move its worktree or cache aside, nor point git elsewhere through .git/commondir", () => {
    const { run, profile } = layout("agy");
    const wt = join(run, "worktree");
    refused(profile, `mv "${wt}" "${join(run, "cache", "wt")}"`);
    refused(profile, `mv "${join(run, "cache")}" "${join(wt, "c")}"`);
    refused(profile, `echo /elsewhere > "${join(wt, ".git", "commondir")}"`);
    expect(existsSync(join(wt, "f"))).toBe(true);
  });

  test("T12: a search-path entry cannot open /private/tmp, the muster base, or a directory the worker writes", () => {
    const { base, profile } = layout("omp");
    mkdirSync(join(base, "runs", "b2"), { recursive: true });
    writeFileSync(join(base, "runs", "b2", "REPORT.md"), "other run");
    refused(profile, "ls /private/tmp");
    expect(refused(profile, `cat "${join(base, "runs", "b2", "REPORT.md")}"`).stdout).not.toContain("other run");
    writeFileSync(join(home, ".cache", "fish-init", "zoxide.fish"), "sibling");
    expect(refused(profile, `cat "${join(home, ".cache", "fish-init", "zoxide.fish")}"`).stdout).not.toContain("sibling");
    expect(seatbeltProfile({ agent: "omp", home, musterBase: base, worktree: join(base, "w"), cache: join(base, "c"), readable: [join(home, ".omp", "agent", "bin")] })).not.toContain(join(home, ".omp", "agent", "bin"));
  });

  test("T13: the muster base stays unreadable inside a tree the worker may read, as with MUSTER_HOME there", () => {
    const { run } = layout("omp");
    const base = join(home, ".omp", "agent", "muster");
    mkdirSync(join(base, "runs", "b2"), { recursive: true });
    writeFileSync(join(base, "runs", "b2", "REPORT.md"), "other run");
    const profile = join(run, "launch", "inside.sb");
    writeFileSync(profile, seatbeltProfile({ agent: "omp", home, musterBase: base, worktree: join(run, "worktree"), cache: join(run, "cache") }));
    expect(sh(profile, `cat "${join(home, ".omp", "agent", "login")}"`).stdout).toContain("readable");
    expect(refused(profile, `cat "${join(base, "runs", "b2", "REPORT.md")}"`).stdout).not.toContain("other run");
  });

  test("T14: the worker cannot write the muster base from a tree it writes, nor move its writable roots or the object store aside, nor plant a symlink in .git", () => {
    const { run } = layout("omp");
    const base = join(home, ".omp", "agent", "muster");
    mkdirSync(join(base, "runs", "b2"), { recursive: true });
    const profile = join(run, "launch", "inside.sb");
    writeFileSync(profile, seatbeltProfile({ agent: "omp", home, musterBase: base, worktree: join(run, "worktree"), cache: join(run, "cache") }));
    expect(sh(profile, `touch "${join(home, ".omp", "agent", "state")}"`).status).toBe(0);
    refused(profile, `touch "${join(base, "runs", "b2", "ANSWER-1.json")}"`);
    mkdirSync(join(run, "worktree", ".git", "objects", "info"), { recursive: true });
    mkdirSync(join(home, ".omp", "run"), { recursive: true });
    refused(profile, `mv "${join(run, "worktree", ".git", "objects", "info")}" "${join(run, "worktree", "oi")}"`);
    refused(profile, `mv "${join(home, ".omp", "run")}" "${join(run, "worktree", "r")}"`);
    refused(profile, `ln -s /etc/hosts "${join(run, "worktree", ".git", "planted")}"`);
    expect(sh(profile, `ln -s /etc/hosts "${join(run, "worktree", "link")}"`).status).toBe(0);
  });

  test("T15: the worker reaches no service on localhost", async () => {
    const { profile } = layout("agy");
    const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response("ok") });
    try {
      const url = `http://127.0.0.1:${server.port}/`;
      // Async: a synchronous spawn would block the server that has to answer.
      expect(await new Response(Bun.spawn(["curl", "-s", url], { stdout: "pipe" }).stdout).text()).toBe("ok");
      const inside = await new Response(Bun.spawn(["/usr/bin/sandbox-exec", "-f", profile, "/bin/sh", "-c", `echo SANDBOXED; curl -s "${url}"`], { stdout: "pipe" }).stdout).text();
      expect(inside).toContain("SANDBOXED");
      expect(inside).not.toContain("ok");
    } finally {
      server.stop(true);
    }
  });

  test("T17: the worker cannot open /dev/tty, the person's own terminal when muster runs from one, nor read the unified log", () => {
    const { profile } = layout("omp");
    // script gives its child a controlling terminal, as a person's terminal does; the agent's own stdio is a pipe, so it has no use for it.
    const withTerminal = (argv: string[]) => spawnSync("/usr/bin/script", ["-q", "/dev/null", ...argv], { encoding: "utf8", input: "" });
    const open = 'echo SANDBOXED; : < /dev/tty && echo READ-OPENED; echo MARK > /dev/tty && echo WRITE-OPENED';
    const control = withTerminal(["/bin/sh", "-c", open]).stdout;
    expect(control).toContain("READ-OPENED");
    expect(control).toContain("WRITE-OPENED");
    const fenced = withTerminal(["/usr/bin/sandbox-exec", "-f", profile, "/bin/sh", "-c", open]).stdout;
    expect(fenced).toContain("SANDBOXED");
    expect(fenced).not.toContain("OPENED");
    expect(fenced).not.toContain("MARK");
    for (const dir of ["/private/var/db/diagnostics", "/private/var/db/uuidtext"]) {
      expect(spawnSync("ls", [dir], { encoding: "utf8" }).stdout).not.toBe("");
      expect(refused(profile, `ls ${dir}`).stdout).toBe("SANDBOXED\n");
    }
  });

  test("T16: the worker reads its agent's own files, not other tools' logins beside them or the agent's browser profiles", () => {
    const agy = layout("agy");
    writeFileSync(join(home, ".gemini", "oauth_creds.json"), "secret");
    writeFileSync(join(home, ".gemini", "antigravity-cli", "state"), "readable");
    expect(sh(agy.profile, `cat "${join(home, ".gemini", "antigravity-cli", "state")}"`).stdout).toContain("readable");
    expect(refused(agy.profile, `cat "${join(home, ".gemini", "oauth_creds.json")}"`).stdout).not.toContain("secret");
    const omp = layout("omp");
    mkdirSync(join(home, ".omp", "browser-profiles"), { recursive: true });
    writeFileSync(join(home, ".omp", "browser-profiles", "Cookies"), "secret");
    expect(refused(omp.profile, `cat "${join(home, ".omp", "browser-profiles", "Cookies")}"`).stdout).not.toContain("secret");
  });

  test("T4: the worker cannot read a credential store, even inside a tree the search path opens", () => {
    const { profile } = layout("omp");
    expect(sh(profile, `cat "${join(home, ".config", "tool", "settings")}"`).stdout).toContain("readable");
    for (const f of [join(home, ".config", "gh", "hosts.yml"), join(home, ".ssh", "id_test")]) {
      expect(refused(profile, `cat "${f}"`).stdout).not.toContain("secret");
    }
  });

  test("T9: the worker reads nothing in /private/tmp, nor any app's preferences through cfprefsd", () => {
    // cfprefsd serves preferences from the real ~/Library/Preferences, so this profile is built for the real home.
    const { run } = layout("agy");
    const profile = join(run, "launch", "real-home.sb");
    writeFileSync(profile, seatbeltProfile({ agent: "agy", home: realpathSync(homedir()), musterBase: join(home, ".cache", "muster"), worktree: join(run, "worktree"), cache: join(run, "cache") }));
    refused(profile, "ls /private/tmp");
    const domain = `com.muster.seatbelt-read-${process.pid}`;
    try {
      expect(spawnSync("defaults", ["write", domain, "k", "secret"]).status).toBe(0);
      expect(refused(profile, `defaults read ${domain} k`).stdout).not.toContain("secret");
    } finally {
      spawnSync("defaults", ["delete", domain]);
    }
  });

  test("T7: under the home the worker reads only its worktree, its agent's home, git's config and the search path", () => {
    const { run, profile } = layout("omp");
    for (const f of [join(run, "worktree", "f"), join(home, ".omp", "agent", "login"), join(home, ".config", "git", "config"), join(home, "bin", "tool")]) {
      expect(sh(profile, `cat "${f}"`).stdout).toContain("readable");
    }
    for (const script of [`cat "${join(home, "elsewhere", "notes")}"`, `ls "${home}"`, `ls "${join(home, "elsewhere")}"`]) {
      expect(refused(profile, script).stdout).not.toContain("notes");
    }
    expect(refused(profile, `cat "${join(home, "elsewhere", "notes")}"`).stdout).not.toContain("readable");
  });

  test("T8: in the worktree the worker cannot write .git/config or .git/hooks, nor move .git aside to reach them", () => {
    const { run, profile } = layout("agy");
    for (const p of [join(run, "worktree", ".git", "config"), join(run, "worktree", ".git", "hooks", "pre-commit")]) {
      refused(profile, `touch "${p}"`);
      expect(existsSync(p)).toBe(false);
    }
    refused(profile, `cd "${join(run, "worktree")}" && mv .git .g`);
    expect(existsSync(join(run, "worktree", ".git", "hooks"))).toBe(true);
    expect(sh(profile, `touch "${join(run, "worktree", ".git", "HEAD")}"`).status).toBe(0);
  });

  test.each(["omp", "agy"] as const)("T18: a %s worker runs node, which reads the system's OpenSSL configuration at startup", (agent) => {
    const found = spawnSync("/usr/bin/which", ["node"], { encoding: "utf8" }).stdout.trim();
    expect(found).not.toBe("");
    const node = realpathSync(found);
    const { profile } = layout(agent, [dirname(node)]);
    // OPENSSL_CONF would point node at another config and skip the read under test.
    const { OPENSSL_CONF: _, ...env } = process.env;
    const r = spawnSync("/usr/bin/sandbox-exec", ["-f", profile, node, "-e", "require('node:crypto').randomBytes(4); console.log('NODE_OK')"], { encoding: "utf8", env });
    expect(r.stderr).not.toContain("OpenSSL configuration error");
    expect(r.stdout).toContain("NODE_OK");
    expect(r.status).toBe(0);
  });
});
