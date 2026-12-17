import { describe, expect, test } from 'bun:test';
import { history, undo, redo } from '@codemirror/commands';
import { EditorState, Transaction } from '@codemirror/state';
import { adoptsIncoming, historyBoundary, incomingTransaction } from './incoming';

const clean = { draft: 'Intro\nBody', baseText: 'Intro\nBody', conflicted: false, reviewOpen: false, busy: false };

describe('adoptsIncoming', () => {
    test('adopts when the draft is clean and nothing is pending', () => {
        expect(adoptsIncoming(clean)).toBe(true);
    });

    test('keeps the review path when the draft has unsaved edits', () => {
        expect(adoptsIncoming({ ...clean, draft: 'Intro\nBody!' })).toBe(false);
    });

    test('keeps the review path while a conflict is open', () => {
        expect(adoptsIncoming({ ...clean, conflicted: true })).toBe(false);
    });

    test('keeps the review path while a change review is open', () => {
        expect(adoptsIncoming({ ...clean, reviewOpen: true })).toBe(false);
    });

    test('waits while a save or lock is in flight', () => {
        expect(adoptsIncoming({ ...clean, busy: true })).toBe(false);
    });
});

describe('incomingTransaction', () => {
    test('returns nothing when the text is already current', () => {
        const state = EditorState.create({ doc: 'Same' });
        expect(incomingTransaction(state, 'Same')).toBeUndefined();
    });

    test('keeps the caret on its text when an edit lands above it', () => {
        const doc = 'Alpha\nBeta gamma\nDelta';
        const caret = doc.indexOf('gamma') + 5;
        const state = EditorState.create({ doc, selection: { anchor: caret } });
        const spec = incomingTransaction(state, 'Intro line here\nAlpha\nBeta gamma\nDelta');
        const next = state.update(spec!).state;
        expect(next.doc.toString()).toBe('Intro line here\nAlpha\nBeta gamma\nDelta');
        expect(next.doc.sliceString(next.selection.main.head - 5, next.selection.main.head)).toBe('gamma');
    });

    test('keeps the caret after a change that removes text above it', () => {
        const state = EditorState.create({ doc: 'Remove me\nKeep caret', selection: { anchor: 17 } });
        const next = state.update(incomingTransaction(state, 'Keep caret')!).state;
        expect(next.doc.toString()).toBe('Keep caret');
        expect(next.selection.main.head).toBe(7);
    });

    test('does not record the adoption in undo history', () => {
        const state = EditorState.create({ doc: 'Old' });
        const spec = incomingTransaction(state, 'New')!;
        const tx = state.update(spec);
        expect(tx.docChanged).toBe(true);
        expect(tx.isUserEvent('undo')).toBe(false);
        expect(tx.annotation(Transaction.addToHistory)).toBe(false);
    });
});

describe('historyBoundary', () => {
    function editor(doc: string) {
        const view = {
            state: EditorState.create({ doc, extensions: [history(), historyBoundary] }),
            dispatch(...specs: Parameters<EditorState['update']>) { view.state = view.state.update(...specs).state; },
        };
        return view as typeof view & Parameters<typeof undo>[0];
    }

    test('undo cannot cross an adopted change', () => {
        const view = editor('LINE ONE\nLINE TWO');
        view.dispatch({ changes: { from: 17, insert: ' mine' }, userEvent: 'input.type' });
        view.dispatch(incomingTransaction(view.state, 'LINE ONE\nREWRITTEN BY AGENT')!);
        undo(view);
        undo(view);
        expect(view.state.doc.toString()).toBe('LINE ONE\nREWRITTEN BY AGENT');
        redo(view);
        expect(view.state.doc.toString()).toBe('LINE ONE\nREWRITTEN BY AGENT');
    });

    test('edits made after the adoption can still be undone', () => {
        const view = editor('One');
        view.dispatch({ changes: { from: 3, insert: ' a' }, userEvent: 'input.type' });
        view.dispatch(incomingTransaction(view.state, 'Uno a')!);
        view.dispatch({ changes: { from: 5, insert: ' b' }, userEvent: 'input.type' });
        undo(view);
        expect(view.state.doc.toString()).toBe('Uno a');
        undo(view);
        expect(view.state.doc.toString()).toBe('Uno a');
    });
});
