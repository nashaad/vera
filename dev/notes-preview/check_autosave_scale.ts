import assert from 'node:assert/strict';
import { Database } from 'bun:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { NotesStore } from '../../extensions/notes/store.ts';
import { edits, rebaseDraft } from './incoming';

const directory = mkdtempSync(join(process.env.AUTOSAVE_TEST_DIR ?? tmpdir(), 'notes-autosave-scale-'));
const path = join(directory, 'notes.sqlite');
const store = NotesStore.open(path);
const count = 10_000;
const timings: number[] = [];
let database: Database | undefined;

function measure<T>(label: string, operation: () => T, iterations = 100): T {
    let result: T | undefined;
    const samples: number[] = [];
    for (let i = 0; i < iterations; i++) {
        const start = performance.now();
        result = operation();
        samples.push(performance.now() - start);
    }
    samples.sort((a, b) => a - b);
    console.log(`${label}: p50=${samples[Math.floor(samples.length * 0.5)].toFixed(3)} ms p99=${samples[Math.floor(samples.length * 0.99)].toFixed(3)} ms max=${samples.at(-1)!.toFixed(3)} ms`);
    return result!;
}

try {
    const text = '# Voyage\n\n' + 'The crow charts a course through the islands.\n'.repeat(45);
    const note = store.create({ title: 'Scale check', text, author: 'person' });
    let rev = note.headRev;
    for (let i = 1; i <= count; i++) {
        const start = performance.now();
        const result = store.save({ id: note.id, baseRev: rev, text: `${text}\nChange ${i}\n`, author: 'person' });
        timings.push(performance.now() - start);
        assert.equal(result.conflicts.length, 0);
        rev = result.rev;
    }
    assert.equal(rev, count + 1);
    timings.sort((a, b) => a - b);
    console.log(`Revisions: ${rev}, note bytes: ${Buffer.byteLength(text)} (10,000 sequential autosave-style writes)`);
    console.log(`Writes: p50=${timings[5000].toFixed(3)} ms p99=${timings[9900].toFixed(3)} ms max=${timings.at(-1)!.toFixed(3)} ms`);
    assert.equal(measure('History, no matches', () => store.history(note.id, { before: 1 })).revisions.length, 0);
    assert.equal(measure('History, few matches', () => store.history(note.id, { before: 4 })).revisions.length, 3);
    assert.equal(measure('History, many matches', () => store.history(note.id)).revisions.length, 50);
    assert.equal(measure('History, middle page', () => store.history(note.id, { before: 5000 })).revisions.length, 50);
    assert.equal(measure('Read current', () => store.read(note.id)).headRev, rev);
    assert.equal(measure('Head and conflict version', () => store.headState(note.id)).rev, rev);
    assert.ok(measure('Rebuild earliest revision', () => store.revision(note.id, 1), 20).startsWith('# Voyage'));
    assert.ok(measure('Rebuild middle revision', () => store.revision(note.id, 4976), 20).includes('Change 4975'));
    const largeBase = Array.from({ length: 1000 }, (_, i) => `line ${i} with enough text for a typical note`).join('\n');
    const largeDraft = largeBase.split('\n').map((line, i) => i % 10 === 0 ? `${line} local` : line).join('\n');
    const largeSaved = largeBase.split('\n').map((line, i) => i % 10 === 5 ? `${line} remote` : line).join('\n');
    const merged = measure('Rebase 45 KB with 100 local and 100 saved edits', () => rebaseDraft(largeBase, largeDraft, largeSaved), 20);
    assert.equal((merged?.match(/ local/g) ?? []).length, 100);
    assert.equal((merged?.match(/ remote/g) ?? []).length, 100);
    const mapped = measure('Editor transaction diff, 45 KB and 100 edits', () => edits(largeDraft, merged!), 20);
    let editorText = largeDraft;
    for (const change of [...mapped].reverse()) editorText = editorText.slice(0, change.from) + change.insert + editorText.slice(change.to);
    assert.equal(editorText, merged);
    for (const kib of [10, 100, 500, 1000]) {
        const largeText = '# Log\n\n' + 'The crow charts a course across the water.\n'.repeat(Math.ceil(kib * 1024 / 43));
        const largeNote = store.create({ title: `Size ${kib} KiB`, text: largeText, author: 'person' });
        let largeRev = largeNote.headRev;
        let edit = 0;
        measure(`Write ${kib} KiB note`, () => {
            const result = store.save({ id: largeNote.id, baseRev: largeRev, text: `${largeText}\nUpdate ${++edit}\n`, author: 'person' });
            largeRev = result.rev;
            return result;
        }, 10);
    }
    database = new Database(path, { readonly: true });
    const counter = database.query<{ total: number }, [string]>('SELECT count(*) AS total FROM revisions WHERE doc = ?');
    assert.equal(measure('SQL revision count', () => counter.get(note.id)!.total), rev);
    const plans: [string, string, (string | number)[]][] = [
        ['History', 'SELECT rev FROM revisions WHERE doc = ? ORDER BY rev DESC LIMIT 51', [note.id]],
        ['History before', 'SELECT rev FROM revisions WHERE doc = ? AND rev < ? ORDER BY rev DESC LIMIT 51', [note.id, rev]],
        ['Count', 'SELECT count(*) FROM revisions WHERE doc = ?', [note.id]],
        ['Snapshot', 'SELECT rev, snapshot FROM revisions WHERE doc = ? AND rev >= ? AND rev < ? AND snapshot IS NOT NULL ORDER BY rev ASC LIMIT 1', [note.id, 4976, rev]],
        ['Reverse patches', 'SELECT rev, reverse_patch FROM revisions WHERE doc = ? AND rev <= ? AND rev > ? ORDER BY rev DESC', [note.id, 5000, 4976]],
    ];
    for (const [label, sql, parameters] of plans) {
        const statement = database.query(`EXPLAIN QUERY PLAN ${sql}`);
        console.log(`${label} plan: ${JSON.stringify(statement.all(...parameters))}`);
    }
} finally {
    database?.close();
    store.close();
    rmSync(directory, { recursive: true, force: true });
}
