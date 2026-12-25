import { Database } from "bun:sqlite";
import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const tmp = mkdtempSync(join(tmpdir(), "cookies-test-"));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

// One cookie name in three flavours: first-party, partitioned, container.
function makeProfile(): string {
  const profile = join(tmp, "profile");
  Bun.spawnSync(["mkdir", "-p", profile]);
  const db = new Database(join(profile, "cookies.sqlite"));
  db.run(`create table moz_cookies (name text, value text, host text, path text, expiry integer,
    isSecure integer, isHttpOnly integer, sameSite integer, originAttributes text not null default '')`);
  const ins = db.prepare("insert into moz_cookies values (?, ?, '.example.com', '/', 2000000000, 1, 1, 1, ?)");
  ins.run("sid", "first-party", "");
  ins.run("sid", "partitioned", "^partitionKey=%28https%2Cother.org%29");
  ins.run("sid", "container", "^userContextId=2");
  db.close();
  return profile;
}

test("copies only the first-party cookie and counts only it", async () => {
  const received: any[] = [];
  const server = Bun.serve({
    port: 0,
    fetch(req, s) { return s.upgrade(req) ? undefined : new Response("no", { status: 400 }); },
    websocket: {
      message(ws, raw) {
        const m = JSON.parse(String(raw));
        if (m.method === "storage.setCookie") received.push(m.params.cookie);
        ws.send(JSON.stringify({ id: m.id, type: "success", result: {} }));
      },
    },
  });
  try {
    const proc = Bun.spawn(["bun", join(import.meta.dir, "../lib/cookies.ts"), String(server.port), "example.com"], {
      env: { ...process.env, ZEN_MAIN_PROFILE: makeProfile() }, stdout: "pipe", stderr: "pipe",
    });
    const out = await new Response(proc.stdout).text();
    expect(await proc.exited).toBe(0);
    expect(received.map((c) => c.value.value)).toEqual(["first-party"]);
    expect(out).toContain("copied 1/1");
  } finally {
    server.stop(true);
  }
});
