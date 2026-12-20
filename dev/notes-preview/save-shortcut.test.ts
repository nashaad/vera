import { expect, test } from 'bun:test';
import { isSaveChord } from './save-shortcut';

const chord = (over: Partial<Parameters<typeof isSaveChord>[0]>) =>
    ({ key: 's', metaKey: false, ctrlKey: false, altKey: false, ...over });

test('Cmd-S and Ctrl-S save', () => {
    expect(isSaveChord(chord({ metaKey: true }))).toBe(true);
    expect(isSaveChord(chord({ ctrlKey: true, key: 'S' }))).toBe(true);
});

test('Cmd-Alt-S is left to the editor mode toggle', () => {
    expect(isSaveChord(chord({ metaKey: true, altKey: true }))).toBe(false);
});
