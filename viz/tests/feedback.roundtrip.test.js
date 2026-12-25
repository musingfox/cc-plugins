import { test, expect, describe } from 'bun:test';
import { readFileSync, readdirSync } from 'fs';
import { join } from 'path';
import { createRequire } from 'module';

const require = createRequire(import.meta.url);
const { createFeedbackModel } = require('../lib/recipes/feedback.model.js');
const M = createFeedbackModel();

const FIXTURES_DIR = join(import.meta.dir, 'fixtures', 'feedback');
const FIXTURES = readdirSync(FIXTURES_DIR).filter(f => f.endsWith('.md')).sort();

describe('feedback fixture preservation', () => {
    for (const f of FIXTURES) {
        const md = readFileSync(join(FIXTURES_DIR, f), 'utf-8');
        test(`${f}: serialize(parse(md)) === md`, () => {
            expect(M.serialize(M.parse(md))).toBe(md);
        });
        test(`${f}: second pass is stable`, () => {
            const a = M.serialize(M.parse(md));
            expect(M.serialize(M.parse(a))).toBe(a);
        });
    }
});

describe('feedback contract', () => {
    const md = readFileSync(join(FIXTURES_DIR, 'sample.md'), 'utf-8');

    test('parses pipe-separated options', () => {
        expect(M.options(M.parse(md))).toEqual(['收工', '實跑驗證', '補缺口']);
    });

    test('body survives a feedback write byte-for-byte', () => {
        const before = M.parse(md);
        const bodyBefore = before.body;
        M.setFeedback(before, '收工', 'looks complete');
        expect(before.body).toBe(bodyBefore);
        const out = M.serialize(before);
        expect(out).toContain('choice: 收工');
        expect(out).toContain('notes: looks complete');
        expect(out.endsWith(bodyBefore)).toBe(true);
    });

    test('notes round-trip multi-line through a single frontmatter line', () => {
        const m = M.parse(md);
        M.setFeedback(m, '收工', 'line one\nline two');
        const reparsed = M.parse(M.serialize(m));
        expect(M.getNotes(reparsed)).toBe('line one\nline two');
        expect(reparsed.fm.notes.indexOf('\n')).toBe(-1);
    });

    test('choice/notes keys appended once, not duplicated on re-set', () => {
        const m = M.parse(md);
        M.setFeedback(m, '收工', 'a');
        M.setFeedback(m, '補缺口', 'b');
        const out = M.serialize(m);
        expect(out.match(/^choice:/gm).length).toBe(1);
        expect(out.match(/^notes:/gm).length).toBe(1);
        expect(out).toContain('choice: 補缺口');
    });

    test('notes-only doc (no options) parses to empty option list', () => {
        const noOpts = '---\nviz: feedback\ntitle: T\nnotes:\n---\n\nbody\n';
        expect(M.options(M.parse(noOpts))).toEqual([]);
    });

    test('single-question doc exposes no questions', () => {
        expect(M.questions(M.parse(md))).toEqual([]);
    });
});

describe('feedback round mode', () => {
    const md = readFileSync(join(FIXTURES_DIR, 'round.md'), 'utf-8');

    test('dotted keys become questions in document order', () => {
        const qs = M.questions(M.parse(md));
        expect(qs.map(q => q.id)).toEqual(['q1', 'q2', 'q3']);
        expect(qs[0].title).toBe('儲存層');
        expect(qs[0].options).toEqual(['留在 SQLite', '換 Postgres', '兩個都探']);
        expect(qs[0].recommend).toBe('換 Postgres');
        expect(qs[0].multi).toBe(true);
        expect(qs[1].multi).toBe(false);
        expect(qs[2].options).toEqual([]);
    });

    test('round mode suppresses the top-level option list', () => {
        expect(M.options(M.parse(md))).toEqual([]);
    });

    test('answers serialize pipe-joined and parse back as an array', () => {
        const m = M.parse(md);
        M.setAnswer(m, 'q1', ['留在 SQLite', '兩個都探'], '兩條都想探一下');
        const out = M.serialize(m);
        expect(out).toContain('q1.choice: 留在 SQLite | 兩個都探');
        const qs = M.questions(M.parse(out));
        expect(qs[0].choice).toEqual(['留在 SQLite', '兩個都探']);
        expect(qs[0].notes).toBe('兩條都想探一下');
        expect(qs[1].choice).toEqual([]);
    });

    test('a missing answer key is inserted inside its own question block', () => {
        const m = M.parse(md);
        M.setAnswer(m, 'q3', [], 'nothing else');
        const lines = M.serialize(m).split('\n');
        const at = k => lines.findIndex(l => l.startsWith(k));
        expect(at('q3.notes:')).toBeGreaterThan(at('q3.title:'));
        expect(at('q3.notes:')).toBeLessThan(at('notes:'));
    });

    test('answer keys are written once, not duplicated on re-answer', () => {
        const m = M.parse(md);
        M.setAnswer(m, 'q2', ['CSV'], '');
        M.setAnswer(m, 'q2', ['JSON'], '');
        const out = M.serialize(m);
        expect(out.match(/^q2\.choice:/gm).length).toBe(1);
        expect(out).toContain('q2.choice: JSON');
    });

    test('per-question notes round-trip multi-line on one line', () => {
        const m = M.parse(md);
        M.setAnswer(m, 'q1', [], 'line one\nline two');
        const reparsed = M.parse(M.serialize(m));
        expect(M.questions(reparsed)[0].notes).toBe('line one\nline two');
        expect(reparsed.fm['q1.notes'].indexOf('\n')).toBe(-1);
    });

    test('body survives answers byte-for-byte', () => {
        const m = M.parse(md);
        const bodyBefore = m.body;
        M.setAnswer(m, 'q1', ['換 Postgres'], 'x');
        M.setAnswer(m, 'q2', ['JSON'], '');
        expect(m.body).toBe(bodyBefore);
        expect(M.serialize(m).endsWith(bodyBefore)).toBe(true);
    });

    test('round-level notes write without introducing a top-level choice', () => {
        const m = M.parse(md);
        M.setNotes(m, 'round-level remark');
        const out = M.serialize(m);
        expect(out).toContain('notes: round-level remark');
        expect(out.match(/^choice:/gm)).toBe(null);
    });

    // A re-click on a single pick keeps it: a double-click, or a second click to look
    // again, used to clear the answer while the page still read as answered.
    test('toggle: multi accumulates, single replaces and a re-click keeps it', () => {
        expect(M.toggle(['a'], 'b', true)).toEqual(['a', 'b']);
        expect(M.toggle(['a', 'b'], 'a', true)).toEqual(['b']);
        expect(M.toggle(['a'], 'b', false)).toEqual(['b']);
        expect(M.toggle(['a'], 'a', false)).toEqual(['a']);
    });

    // '#' is an ordinary character in a value, so a template written with trailing
    // "# leave empty" annotations produces a brief whose every decision already reads
    // as answered. Authors keep templates comment-free; the parser stays literal so a
    // title or an answer may contain '#' without being truncated.
    test('a trailing # is part of the value, not a comment', () => {
        const m = M.parse([
            '---',
            'viz: feedback',
            'q1.title: which #tag wins?',
            'q1.options: A | B',
            'q1.multi: true  # optional',
            'q1.choice:  # leave empty',
            '---',
            'body'
        ].join('\n'));
        const q = M.questions(m)[0];
        expect(q.title).toBe('which #tag wins?');
        expect(q.multi).toBe(false);
        expect(q.choice).toEqual(['# leave empty']);
    });
});

describe('feedback frontmatter fidelity', () => {
    const fx = f => readFileSync(join(FIXTURES_DIR, f), 'utf-8');

    test('quoted notes text survives two save/load cycles', () => {
        const m = M.parse(fx('sample.md'));
        M.setFeedback(m, '收工', '改成 "快取"');
        const once = M.serialize(m);
        const m2 = M.parse(once);
        expect(M.getNotes(m2)).toBe('改成 "快取"');
        const twice = M.serialize(m2);
        expect(twice).toBe(once);
        expect(M.getNotes(M.parse(twice))).toBe('改成 "快取"');
    });

    test('answering keeps the tags list and quoted title intact', () => {
        const m = M.parse(fx('yaml-list.md'));
        M.setFeedback(m, 'A', 'ok');
        const out = M.serialize(m);
        expect(out).toContain('title: "Say: hi"\n');
        expect(out).toContain('tags:\n- a\n- b\nlabels:\n  - x\n  - y\n# 備註：這行不是鍵\n');
        expect(out).toContain('choice: A\nnotes: ok\n');
    });

    test('quotes strip only around a single quoted scalar', () => {
        const m = M.parse('---\na: "x"\nb: \'y\'\nc: "p" | "q"\nd: ""\ne: \'\'\nf: "x\'\nnotes: "n"\nq1.notes: \'m\'\n---\n');
        expect(m.fm.a).toBe('x');
        expect(m.fm.b).toBe('y');
        expect(m.fm.c).toBe('"p" | "q"');
        expect(m.fm.d).toBe('');
        expect(m.fm.e).toBe('');
        expect(m.fm.f).toBe('"x\'');
        expect(m.fm.notes).toBe('"n"');
        expect(m.fm['q1.notes']).toBe("'m'");
    });

    test('quoted options and recommend split per segment and match', () => {
        const m = M.parse(fx('yaml-list.md'));
        expect(M.options(m)).toEqual(['A', 'B']);
        expect(m.fm.recommend).toBe('A');
        M.setFeedback(m, 'B', '');
        const re = M.parse(M.serialize(m));
        expect(M.options(re)).toContain(re.fm.choice);
        const r = M.parse('---\nq1.title: T\nq1.options: "X" | \'Y\'\nq1.recommend: "X"\nq1.choice: "Y"\n---\n');
        const q = M.questions(r)[0];
        expect(q.options).toEqual(['X', 'Y']);
        expect(q.recommend).toBe('X');
        expect(q.choice).toEqual(['Y']);
    });

    test('blank line and comment between keys survive answering q1', () => {
        const md = '---\nq1.title: T1\nq1.options: A | B\nq1.choice:\nq1.notes:\n\n# next question\nq2.title: "T2: x"\n---\nb\n';
        const m = M.parse(md);
        M.setAnswer(m, 'q1', ['A'], 'n');
        expect(M.serialize(m)).toBe('---\nq1.title: T1\nq1.options: A | B\nq1.choice: A\nq1.notes: n\n\n# next question\nq2.title: "T2: x"\n---\nb\n');
    });

    test('old indented lines of a rewritten key do not linger', () => {
        const md = '---\nviz: feedback\nnotes: |\n  old line one\n  old line two\nafter: keep\n---\nb\n';
        const m = M.parse(md);
        M.setNotes(m, 'new');
        expect(M.serialize(m)).toBe('---\nviz: feedback\nnotes: new\nafter: keep\n---\nb\n');
    });

    test('lines before the first key are preserved', () => {
        const md = '---\n# lead comment\nviz: feedback\n---\nb\n';
        expect(M.serialize(M.parse(md))).toBe(md);
    });
});

// The recipe doc's templates are what agents copy; parse them as written.
describe('feedback recipe templates parse clean', () => {
    const doc = readFileSync(join(import.meta.dir, '..', 'skills', 'viz-render',
        'references', 'recipes', 'feedback.md'), 'utf-8');
    const blocks = [...doc.matchAll(/```markdown\n(---\n[\s\S]*?\n---\n[\s\S]*?)```/g)]
        .map(b => b[1]);

    test('templates found: single, round, worked example', () => {
        expect(blocks.length).toBe(3);
    });

    test('single-question template: answers empty, labels clean', () => {
        const m = M.parse(blocks[0]);
        expect(m.fm.choice).toBe('');
        expect(m.fm.notes).toBe('');
        for (const o of M.options(m)) expect(o).not.toContain('#');
        for (const v of Object.values(m.fm)) expect(v).not.toMatch(/#|\(/);
    });

    test('round template: multi true, answers empty, labels clean', () => {
        const m = M.parse(blocks[1]);
        const [q1, q2] = M.questions(m);
        expect(q1.multi).toBe(true);
        expect(q1.choice).toEqual([]);
        expect(q1.notes).toBe('');
        expect(q2.choice).toEqual([]);
        expect(m.fm.notes).toBe('');
        for (const q of [q1, q2]) for (const o of q.options) expect(o).not.toContain('#');
        for (const v of Object.values(m.fm)) expect(v).not.toMatch(/#|\(/);
    });
});
