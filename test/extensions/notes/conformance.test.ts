import { expect, test } from 'bun:test';
import { applyAnchoredPatch, checkMergeReparse, createReversePatch, liftIds, merge3 as mergeNotes, parseLinks, readSection, rebuildRevision } from '../../../extensions/notes/core/index.ts';
import { merge3Reference } from '../../../extensions/notes/core/merge3.ts';
import { tryPlainSave } from '../../../extensions/notes/core/plain-save.ts';
import { examples } from '../../fixtures/notes/examples.ts';
import { idDeletionConflicts, idMergeCases } from '../../fixtures/notes/id-merges.ts';
import { reparseCases } from '../../fixtures/notes/reparse.ts';

function merge3(base: string, mine: string, head: string) {
    const result = mergeNotes(base, mine, head);
    if (!result.ok) return result;
    const baseIds = liftIds(base).ids.map((marker) => marker.id);
    const incoming = liftIds(mine, baseIds).ids.map((marker) => marker.id);
    const known = [...new Set([...baseIds, ...incoming])];
    const merged = new Set(liftIds(result.text, known).ids.map((marker) => marker.id));
    const conflictIds = new Set(result.conflicts.flatMap((conflict) => liftIds(conflict.mine, known).ids.map((marker) => marker.id)));
    for (const id of new Set(incoming)) {
        if (merged.has(id)) continue;
        const locations = [
            result.ids.deletedIds.includes(id),
            result.ids.aliases.some((alias) => alias.id === id),
            result.ids.strippedIds.includes(id),
            conflictIds.has(id),
        ];
        expect(locations.filter(Boolean).length).toBe(1);
    }
    return result;
}

function expectPlainSaveParity(base: string, mine: string): void {
    expect(merge3(base, mine, base)).toEqual(merge3Reference(base, mine, base));
}

for (const fixture of [...idMergeCases, ...idDeletionConflicts]) {
    test(`@core Notes plain save parity: ${fixture.name}`, () => {
        expectPlainSaveParity(fixture.base, fixture.mine);
        expectPlainSaveParity(fixture.base, fixture.head);
        expectPlainSaveParity(fixture.head, fixture.mine);
    });
}

for (const fixture of reparseCases) {
    test(`@core Notes plain save re-parse parity: ${fixture.name}`, () => {
        expectPlainSaveParity(fixture.head, fixture.incoming);
        expectPlainSaveParity(fixture.head, fixture.result);
        expectPlainSaveParity(fixture.incoming, fixture.result);
    });
}

for (const [name, fixture] of Object.entries(examples)) {
    test(`@core Notes plain save example parity: ${name}`, () => {
        if (name === 'Q') {
            const { baseUnit, byteLength, anchor, expected } = examples.Q;
            const prefix = baseUnit.repeat(byteLength - anchor.length);
            expectPlainSaveParity(prefix + anchor, prefix + expected);
            return;
        }
        const values = fixture as Record<string, unknown>;
        const base = typeof values.base === 'string' ? values.base : '';
        const variants = ['mine', 'head', 'expected', 'input', 'splitInput', 'splitExpected', 'separate', 'risks', 'checklist', 'expectedChecklist']
            .map((key) => values[key]).filter((value): value is string => typeof value === 'string');
        if (variants.length === 0) variants.push(base);
        for (const mine of variants) expectPlainSaveParity(base, mine);
    });
}

test('@core Notes guarded plain saves use the linear path', () => {
    for (const [base, mine] of [
        ['A\nB\n', 'A edited\nB edited\n'],
        ['A ^id\nB\n', 'A edited ^id\nB\n'],
        ['Same ^a\n\nSame ^b\n', 'Same\n\nSame\n'],
    ] as const) {
        const reference = merge3Reference(base, mine, base);
        if (!reference.ok) throw new Error('Expected a successful plain save');
        expect(tryPlainSave(base, mine)).toEqual(reference);
    }
    expect(tryPlainSave('A ^id\nB\n', 'A\nB ^id\n')).toBeNull();
});

test('@core Notes plain save parity with an embedded existing ID', () => {
    expectPlainSaveParity('A ^a B\n# Title ^a\n    code ^ignored', 'x `z`\n# Title ^a\n    code ^ignored');
});

for (const fixture of idMergeCases) {
    test(`@core Notes ID merge: ${fixture.name}`, () => {
        expect(merge3(fixture.base, fixture.mine, fixture.head)).toEqual({
            ok: true,
            text: fixture.expected.text,
            conflicts: [],
            ids: fixture.expected.ids,
        });
    });
}

for (const fixture of idDeletionConflicts) {
    test(`@core Notes ID deletion conflict: ${fixture.name}`, () => {
        expect(merge3(fixture.base, fixture.mine, fixture.head)).toEqual({
            ok: true,
            ...fixture.expected,
        });
    });
}

for (const fixture of reparseCases) {
    test(`@core Notes re-parse: ${fixture.name}`, () => {
        expect(checkMergeReparse(fixture.result, fixture.head, fixture.incoming)).toEqual(fixture.failures);
    });
}

for (const name of ['A', 'C', 'G'] as const) {
    test(`@core Notes ${name}: anchored operations`, () => {
        const fixture = examples[name];
        const head = name === 'G' ? examples.G.head : fixture.base;
        expect(applyAnchoredPatch(fixture.base, head, fixture.ops, 8)).toMatchObject({ ok: true, text: fixture.expected });
    });
}

test('@core Notes B: exact anchors', () => {
    const { base, missing, ambiguous, matches } = examples.B;
    expect(applyAnchoredPatch(base, base, [{ op: 'replace', anchor: missing, text: '' }], 8)).toEqual({ ok: false, error: 'anchor_not_found', head_rev: 8 });
    expect(applyAnchoredPatch(base, base, [{ op: 'replace', anchor: ambiguous, text: '' }], 8)).toEqual({ ok: false, error: 'anchor_ambiguous', matches });
});

test('@core Notes D: section by heading', () => {
    expect(readSection(examples.D.base, examples.D.heading)).toBe(examples.D.expected);
});

test('@core Notes E: rebuild an earlier revision', () => {
    const { base, head, expected } = examples.E;
    expect(rebuildRevision({ rev: 8, text: head }, 7, [{ rev: 8, reversePatch: createReversePatch(base, head) }])).toBe(expected);
});

for (const name of ['F', 'J', 'K', 'P'] as const) {
    test(`@core Notes ${name}: clean merge`, () => {
        const { base, mine, head, expected } = examples[name];
        expect(merge3(base, mine, head)).toMatchObject({ ok: true, text: expected, conflicts: [] });
    });
}

for (const name of ['H', 'I', 'toast'] as const) {
    test(`@core Notes ${name}: head and conflict`, () => {
        const { base, mine, head, expected, conflict } = examples[name];
        expect(merge3(base, mine, head)).toMatchObject({ ok: true, text: expected, conflicts: [conflict] });
    });
}

test('@core Notes I: separate sentence remains a conflict with suggestion', () => {
    const { base, head, separate, suggestion } = examples.I;
    expect(merge3(base, separate, head)).toMatchObject({ ok: true, text: head, conflicts: [{ kept: 'The launch is Monday.', base: 'The launch is Friday.', mine: 'The launch is Friday. Pending legal.', suggested: suggestion }] });
});

test('@core Notes L: record both move and edit outcomes', () => {
    const { base, head, risks, checklist, expectedRisks, expectedChecklist } = examples.L;
    expect(merge3(base, risks, head)).toMatchObject({ ok: true, ...expectedRisks });
    expect(merge3(base, checklist, head)).toMatchObject({ ok: true, text: expectedChecklist, conflicts: [] });
});

test('@core Notes M: retain a dropped ID on edits and splits', () => {
    const { base, input, expected, splitInput, splitExpected } = examples.M;
    expect(applyAnchoredPatch(base, base, [{ op: 'replace', anchor: base, text: input }], 8))
        .toMatchObject({ ok: true, text: expected, kept_ids: ['launch-date'] });
    expect(applyAnchoredPatch(base, base, [{ op: 'replace', anchor: base, text: splitInput }], 8))
        .toMatchObject({ ok: true, text: splitExpected, kept_ids: ['launch-date'] });
});

test('@core Notes N: escape an introduced stray caret', () => {
    const { base, input, expected, escaped } = examples.N;
    expect(applyAnchoredPatch(base, base, [{ op: 'insert_after', anchor: '', text: input }], 1))
        .toMatchObject({ ok: true, text: expected, escaped });
});

test('@core Notes O: preserve image path bytes through a text edit', () => {
    const { base, anchor, input, expected } = examples.O;
    expect(applyAnchoredPatch(base, base, [{ op: 'replace', anchor, text: input }], 7)).toMatchObject({ ok: true, text: expected });
    expect(parseLinks(expected)).toMatchObject([{ target: './chart.png', embed: true }]);
});

test('@core Notes Q: core preserves a 4.3 MB patch above the save limit', () => {
    const { baseUnit, byteLength, anchor, input, expected } = examples.Q;
    const prefix = baseUnit.repeat(byteLength - anchor.length);
    const base = prefix + anchor;
    expect(new TextEncoder().encode(base).length).toBe(byteLength);
    expect(applyAnchoredPatch(base, base, [{ op: 'replace', anchor, text: input }], 7)).toMatchObject({ ok: true, text: prefix + expected });
});

for (const ending of ['\n', '', '\r\n']) {
    test(`@core Notes preserve text bytes with ${JSON.stringify(ending)} ending`, () => {
        const separator = ending || '\n';
        const base = `# Café${separator}\tnaïve crow${separator}unchanged${ending}`;
        const mine = base.replace('naïve', 'bright');
        const head = base.replace('unchanged', 'changed');
        expect(merge3(base, base, base)).toMatchObject({ ok: true, text: base, conflicts: [] });
        expect(merge3(base, mine, head)).toMatchObject({ ok: true, text: mine.replace('unchanged', 'changed'), conflicts: [] });
    });
}
