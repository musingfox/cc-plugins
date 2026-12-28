import { test, expect, describe, beforeAll, afterAll } from 'bun:test';
import { mkdtempSync, mkdirSync, cpSync, readFileSync, writeFileSync, readdirSync, rmSync, chmodSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import { spawnSync } from 'child_process';

// Runs a copy of lib/render.sh with /tmp/viz redirected into a temp dir and
// fake open / curl / lsof on PATH, so no real server or browser is started.
// The copied templates are replaced by one-line markers so the test can tell
// which template render.sh picked.
const GENERIC = 'MARKER-GENERIC-TEMPLATE';
const FEEDBACK = 'MARKER-FEEDBACK-TEMPLATE';

let root, work;

beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), 'viz-recipe-'));
    const lib = join(root, 'lib');
    cpSync(join(import.meta.dir, '..', 'lib'), lib, { recursive: true });
    const script = join(lib, 'render.sh');
    writeFileSync(script, readFileSync(script, 'utf-8').split('/tmp/viz').join(join(root, 'out')));
    writeFileSync(join(lib, 'template.html'), `${GENERIC} DOC_NAME_PLACEHOLDER\n`);
    writeFileSync(join(lib, 'recipes', 'feedback.html'), `${FEEDBACK} DOC_NAME_PLACEHOLDER\n`);

    const bin = join(root, 'bin');
    mkdirSync(bin);
    for (const [name, body] of [['open', 'exit 0'], ['curl', 'exit 0'], ['lsof', 'exit 0']]) {
        writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`);
        chmodSync(join(bin, name), 0o755);
    }
    work = join(root, 'work');
    mkdirSync(work);
});

afterAll(() => rmSync(root, { recursive: true, force: true }));

function render(name, md) {
    const input = join(work, `${name}.md`);
    writeFileSync(input, md);
    const env = { ...process.env, PATH: `${join(root, 'bin')}:${process.env.PATH}` };
    delete env.SSH_CLIENT;
    delete env.SSH_CONNECTION;
    const r = spawnSync('bash', [join(root, 'lib', 'render.sh'), input, name], { cwd: work, env, encoding: 'utf-8' });
    expect(r.status).toBe(0);
    const outFile = r.stdout.split('\n')[0];
    expect(outFile.startsWith(join(root, 'out'))).toBe(true);
    return readFileSync(outFile, 'utf-8');
}

describe('render.sh recipe detection reads only the leading frontmatter', () => {
    test('viz: feedback only in a body code block uses the generic template', () => {
        const html = render('body-example', [
            '---', 'title: notes', '---', '', 'Example:', '', '```', '---', 'viz: feedback', '---', '```', '',
        ].join('\n'));
        expect(html).toContain(GENERIC);
        expect(html).not.toContain(FEEDBACK);
    });

    test('viz: feedback in the frontmatter uses the feedback template', () => {
        const html = render('fm-feedback', ['---', 'viz: feedback', '---', '', '# Hi', ''].join('\n'));
        expect(html).toContain(FEEDBACK);
        expect(html).not.toContain(GENERIC);
    });

    test('no frontmatter uses the generic template', () => {
        const html = render('no-fm', ['# Hi', '', '---', 'viz: feedback', '---', ''].join('\n'));
        expect(html).toContain(GENERIC);
        expect(html).not.toContain(FEEDBACK);
    });

    test('unterminated frontmatter counts as no frontmatter', () => {
        const html = render('unterminated', ['---', 'viz: feedback', '', '# Hi', ''].join('\n'));
        expect(html).toContain(GENERIC);
        expect(html).not.toContain(FEEDBACK);
    });
});
