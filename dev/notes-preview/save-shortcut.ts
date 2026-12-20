interface KeyChord {
    key: string;
    metaKey: boolean;
    ctrlKey: boolean;
    altKey: boolean;
}

// Mod-Alt-s belongs to the editor's Formatted/Markdown toggle, so Alt must not count as save.
export function isSaveChord(event: KeyChord): boolean {
    return (event.metaKey || event.ctrlKey) && !event.altKey && event.key.toLowerCase() === 's';
}
