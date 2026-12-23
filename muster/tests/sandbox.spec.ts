import { describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { homedir } from "node:os";
import * as sandbox from "../src/sandbox";
import { resolveAllowedHosts, sandboxOption, workerTempDirs } from "../src/sandbox";
import { USER_TEMP_WRITES } from "./support/user-temp";

const DEFAULT_HOSTS = ["registry.npmjs.org"];

describe("sandbox settings", () => {
  test("T11: resolveAllowedHosts appends valid entries to the defaults and rejects a bare wildcard", () => {
    expect(resolveAllowedHosts({ MUSTER_ALLOW_HOSTS: "a.org" })).toStrictEqual([...DEFAULT_HOSTS, "a.org"]);
    expect(resolveAllowedHosts({})).toStrictEqual(DEFAULT_HOSTS);
    expect(() => resolveAllowedHosts({ MUSTER_ALLOW_HOSTS: "*" })).toThrow();
  });

  test("R1: github.com is off the defaults, because the worker can read git credentials, and MUSTER_ALLOW_HOSTS can still add it", () => {
    expect(resolveAllowedHosts({})).not.toContain("github.com");
    expect(resolveAllowedHosts({ MUSTER_ALLOW_HOSTS: "github.com" })).toStrictEqual([...DEFAULT_HOSTS, "github.com"]);
  });
});

describe("sandbox option filesystem rules", () => {
  test("R2: filesystem denies the credential stores under HOME and allows writes to the cache and the user temp dir only; no denyWrite", () => {
    expect("defaultTempRoots" in sandbox).toBe(false);
    const option = sandboxOption({ env: { HOME: "/home/u" }, cache: "/r/cache", allowedHosts: DEFAULT_HOSTS, userTemp: "/var/folders/u/T/" });
    expect(option.filesystem).toStrictEqual({
      denyRead: [
        "/home/u/.npmrc",
        "/home/u/.config/gh",
        "/home/u/.git-credentials",
        "/home/u/.config/git/credentials",
        "/home/u/.netrc",
        "/home/u/.aws",
        "/home/u/.docker/config.json",
        "/home/u/Library/Keychains",
        "/home/u/.ssh",
        "/home/u/.pi",
        "/home/u/.config/gcloud",
        "/home/u/.kube",
        "/home/u/.cargo/credentials.toml",
        "/home/u/.pypirc",
      ],
      allowWrite: ["/r/cache", "/var/folders/u/T/"],
    });
    expect(JSON.stringify(option)).not.toMatch(/denyWrite|tempRoots|runTmp/);
  });

  test("R4: Apple mktemp ignores TMPDIR and writes to the per-user temp dir, so on macOS that dir is writable by default", () => {
    const option = sandboxOption({ env: { HOME: "/home/u" }, cache: "/r/cache", allowedHosts: DEFAULT_HOSTS });
    if (process.platform !== "darwin") {
      expect(option.filesystem.allowWrite).toStrictEqual(["/r/cache"]);
      return;
    }
    const userTemp = execFileSync("getconf", ["DARWIN_USER_TEMP_DIR"], { encoding: "utf8" }).trim();
    expect(option.filesystem.allowWrite).toStrictEqual(["/r/cache", userTemp]);
  });

  test("H3: allowedDomains are the hosts passed in, whatever MUSTER_ALLOW_HOSTS the env holds", () => {
    const option = sandboxOption({ env: { MUSTER_ALLOW_HOSTS: "b.org" }, cache: "/r/cache", allowedHosts: [...DEFAULT_HOSTS, "a.org"] });
    expect(option.network.allowedDomains).toStrictEqual([...DEFAULT_HOSTS, "a.org"]);
  });

  test("H4: local ports are open while other hosts stay on the strict allowlist", () => {
    const { network } = sandboxOption({ env: {}, cache: "/r/cache", allowedHosts: DEFAULT_HOSTS });
    expect(network).toStrictEqual({ allowedDomains: DEFAULT_HOSTS, strictAllowlist: true, allowLocalBinding: true });
  });

  test("R3: without HOME in the env the denied paths come from the user's home directory", () => {
    const option = sandboxOption({ env: {}, cache: "/r/cache", allowedHosts: DEFAULT_HOSTS });
    expect(option.filesystem.denyRead.every((p) => p.startsWith(homedir() + "/"))).toBe(true);
  });
});

describe("worker temp dirs", () => {
  test("R5: the file-tool temp roots are the per-user temp dir only, not Claude Code's shared /tmp/claude-<uid>", () => {
    if (process.platform === "win32") return;
    expect(workerTempDirs()).toStrictEqual([...USER_TEMP_WRITES]);
  });
});
