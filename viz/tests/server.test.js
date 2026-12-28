import { test, expect, describe, beforeAll, afterAll } from 'bun:test';
import { mkdtempSync, writeFileSync, readFileSync, mkdirSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { request } from 'http';

// Runs lib/server.py's Handler on an ephemeral port with a temp ROOT, so the
// test neither touches /tmp/viz nor races a viz server already on 18090.
const LIB_DIR = join(import.meta.dir, '..', 'lib');
const ORIGINAL = '# original\n';

let dir, root, proc, port;

function md(name) {
    const p = join(dir, name);
    writeFileSync(p, ORIGINAL);
    return p;
}

function send(method, path, headers = {}, body) {
    return new Promise((resolve, reject) => {
        const req = request({ host: '127.0.0.1', port, method, path, headers: { Host: `127.0.0.1:${port}`, ...headers } }, res => {
            let data = '';
            res.setEncoding('utf8');
            res.on('data', chunk => { data += chunk; });
            res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: data }));
        });
        req.on('error', reject);
        if (body !== undefined) req.write(body);
        req.end();
    });
}

const read = (p, headers) => send('GET', '/api/read?path=' + encodeURIComponent(p), headers);
const save = (p, headers, contentType = 'application/json') => {
    const body = JSON.stringify({ path: p, content: '# overwritten\n', mtime: null });
    return send('POST', '/api/save', { 'Content-Type': contentType, 'Content-Length': Buffer.byteLength(body), ...headers }, body);
};

beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'viz-server-'));
    root = join(dir, 'root');
    mkdirSync(join(root, 'work'), { recursive: true });
    writeFileSync(join(root, 'work', 'page.html'), '<p>page</p>');
    const script = [
        'import sys',
        'sys.path.insert(0, sys.argv[1])',
        'import server',
        'from http.server import ThreadingHTTPServer',
        'server.ROOT = sys.argv[2]',
        'httpd = ThreadingHTTPServer(("127.0.0.1", 0), server.Handler)',
        'print(httpd.server_address[1], flush=True)',
        'httpd.serve_forever()',
    ].join('\n');
    proc = Bun.spawn(['python3', '-B', '-c', script, LIB_DIR, root], { stdout: 'pipe', stderr: 'inherit' });
    const reader = proc.stdout.getReader();
    let out = '';
    while (!out.includes('\n')) {
        const { value, done } = await reader.read();
        if (done) throw new Error('server exited before printing its port');
        out += new TextDecoder().decode(value);
    }
    port = parseInt(out, 10);
});

afterAll(() => {
    proc.kill();
    rmSync(dir, { recursive: true, force: true });
});

describe('viz server refuses other sites', () => {
    test('a read with a foreign Origin is refused', async () => {
        const res = await read(md('read-foreign.md'), { Origin: 'https://evil.example' });
        expect(res.status).toBe(403);
        expect(res.body).not.toContain('original');
    });

    test('a text/plain save with a foreign Origin is refused and the file is unchanged', async () => {
        const p = md('save-foreign.md');
        const res = await save(p, { Origin: 'https://evil.example' }, 'text/plain');
        expect(res.status).toBe(403);
        expect(readFileSync(p, 'utf-8')).toBe(ORIGINAL);
    });

    test('Sec-Fetch-Site: cross-site is refused even when Origin matches Host', async () => {
        const p = md('save-cross-site.md');
        const headers = { Origin: `http://127.0.0.1:${port}`, 'Sec-Fetch-Site': 'cross-site' };
        expect((await read(p, headers)).status).toBe(403);
        expect((await save(p, headers)).status).toBe(403);
        expect(readFileSync(p, 'utf-8')).toBe(ORIGINAL);
    });

    test('Sec-Fetch-Site: same-site is refused', async () => {
        const res = await read(md('read-same-site.md'), { 'Sec-Fetch-Site': 'same-site' });
        expect(res.status).toBe(403);
    });

    test('a Host that is not an IP, localhost or *.ts.net is refused, static pages included', async () => {
        const host = { Host: `evil.example:${port}` };
        expect((await read(md('read-rebind.md'), host)).status).toBe(403);
        const page = await send('GET', '/work/page.html', host);
        expect(page.status).toBe(403);
        expect(page.body).not.toContain('page');
        const p = md('save-rebind.md');
        expect((await save(p, host)).status).toBe(403);
        expect(readFileSync(p, 'utf-8')).toBe(ORIGINAL);
    });

    test('responses carry no Access-Control-Allow-Origin', async () => {
        const res = await read(md('read-cors.md'));
        expect(res.headers['access-control-allow-origin']).toBeUndefined();
        const health = await send('GET', '/api/health');
        expect(health.headers['access-control-allow-origin']).toBeUndefined();
    });
});

describe('viz server keeps serving its own pages', () => {
    test('a save whose Origin matches Host succeeds', async () => {
        const p = md('save-same-origin.md');
        const res = await save(p, { Origin: `http://127.0.0.1:${port}` });
        expect(res.status).toBe(200);
        expect(readFileSync(p, 'utf-8')).toBe('# overwritten\n');
    });

    test('a read without Origin succeeds', async () => {
        const res = await read(md('read-no-origin.md'));
        expect(res.status).toBe(200);
        expect(JSON.parse(res.body).content).toBe(ORIGINAL);
    });

    test('a same-origin save through a *.ts.net name succeeds', async () => {
        const p = md('save-tailnet.md');
        const res = await save(p, { Host: 'x.y.ts.net:18090', Origin: 'https://x.y.ts.net:18090', 'Sec-Fetch-Site': 'same-origin' });
        expect(res.status).toBe(200);
        expect(readFileSync(p, 'utf-8')).toBe('# overwritten\n');
    });

    test('a same-origin save through a proxy that rewrites Host to loopback succeeds', async () => {
        const p = md('save-proxied.md');
        const res = await save(p, { Origin: 'https://x.y.ts.net:18090', 'Sec-Fetch-Site': 'same-origin' });
        expect(res.status).toBe(200);
        expect(readFileSync(p, 'utf-8')).toBe('# overwritten\n');
    });

    test('a static page and the health check answer on localhost and an IP', async () => {
        expect((await send('GET', '/work/page.html', { Host: `localhost:${port}`, 'Sec-Fetch-Site': 'none' })).status).toBe(200);
        expect((await send('GET', '/work/page.html', { Host: `100.64.0.1:${port}` })).status).toBe(200);
        expect((await send('GET', '/api/health', { Host: `[::1]:${port}` })).status).toBe(200);
    });
});
