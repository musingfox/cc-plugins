import { test, expect, describe } from 'bun:test';
import { spawnSync } from 'child_process';
import { readFileSync, mkdtempSync, writeFileSync, existsSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

// Pull listener_pid and start_viz_server out of render.sh and run them with
// shell-function fakes for curl, lsof, kill, nohup, sleep. Nothing real is
// started or signalled; /tmp/viz is swapped for a temp dir.
const src = readFileSync(join(import.meta.dir, '../lib/render.sh'), 'utf8');
const fn = name => {
    const m = src.match(new RegExp(`^${name}\\(\\) \\{\\n[\\s\\S]*?\\n\\}\\n`, 'm'));
    if (!m) throw new Error(`function ${name} not found in render.sh`);
    return m[0];
};
const FUNCS = fn('listener_pid') + fn('start_viz_server');

// healthy: ports answering as viz; other200: ports answering 200 with a non-viz body;
// listening: ports bound by something; loopbackOnly: viz listens on 127.0.0.1 only.
function run({ healthy = [], other200 = [], listening = [], loopbackOnly = false, ssh = false, bind = '127.0.0.1' }) {
    const dir = mkdtempSync(join(tmpdir(), 'viz-port-'));
    const log = join(dir, 'calls.log');
    writeFileSync(log, '');
    const script = `
set -uo pipefail
LOG='${log}'
HEALTHY=" ${healthy.join(' ')} "
OTHER=" ${other200.join(' ')} "
LISTEN=" ${[...healthy, ...other200, ...listening].join(' ')} "
LOOPBACK_ONLY=${loopbackOnly ? 1 : 0}
port_of() { local a; for a in "$@"; do case "$a" in *:[0-9]*) a="\${a##*:}"; echo "\${a%%/*}"; return;; esac; done; }
curl() {
    local p; p=$(port_of "$@")
    case "$HEALTHY" in *" $p "*) echo '{"ok": true, "service" : "viz"}'; return 0;; esac
    case "$OTHER" in *" $p "*) echo '{"ok": true}'; return 0;; esac
    return 22
}
lsof() {
    local p; p=$(port_of "$@")
    case "$LISTEN" in *" $p "*) ;; *) return 1;; esac
    case "$*" in
        "-t "*) echo 4242;;
        *-nP*) if [ "$LOOPBACK_ONLY" = 1 ]; then echo "python3 4242 u IPv4 TCP 127.0.0.1:$p (LISTEN)"; else echo "python3 4242 u IPv4 TCP *:$p (LISTEN)"; fi;;
    esac
    return 0
}
kill() { echo "kill $*" >> "$LOG"; }
nohup() { echo "nohup $*" >> "$LOG"; }
sleep() { :; }
${FUNCS.replaceAll('/tmp/viz', dir)}
SERVER_SCRIPT=/nonexistent
VIZ_PORT=18090
start_viz_server ${bind}
echo "PORT=$VIZ_PORT"
`;
    const env = { PATH: process.env.PATH };
    if (ssh) env.SSH_CONNECTION = '1.2.3.4 1 5.6.7.8 22';
    const r = spawnSync('bash', ['-c', script], { env, encoding: 'utf8' });
    const calls = readFileSync(log, 'utf8').split('\n').filter(Boolean);
    return { port: (r.stdout.match(/PORT=(\d+)/) || [])[1], calls, kills: calls.filter(c => c.startsWith('kill')), stderr: r.stderr };
}

describe('start_viz_server port choice', () => {
    test('(a) healthy viz on 18091, 18090 free: use 18091, kill nothing', () => {
        const r = run({ healthy: [18091] });
        expect(r.port).toBe('18091');
        expect(r.kills).toEqual([]);
        expect(r.calls.filter(c => c.startsWith('nohup'))).toEqual([]);
    });

    test('(b) no healthy server: first free port 18090', () => {
        const r = run({});
        expect(r.port).toBe('18090');
    });

    test('(c) SSH hitting a loopback-only viz server restarts it', () => {
        const r = run({ healthy: [18090], loopbackOnly: true, ssh: true, bind: '0.0.0.0' });
        expect(r.port).toBe('18090');
        expect(r.kills).toEqual(['kill 4242']);
        expect(r.calls.some(c => c.startsWith('nohup'))).toBe(true);
    });

    test('(d) 200 from a non-viz service on 18091 is skipped: use 18090', () => {
        const r = run({ other200: [18091] });
        expect(r.port).toBe('18090');
        expect(r.kills).toEqual([]);
    });

});
