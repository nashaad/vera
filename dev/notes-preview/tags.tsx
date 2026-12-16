import React, {useEffect, useRef, useState} from 'react';
import {NOTE_TAGS_CHANNEL, type NotesApi} from '../../extensions/notes/browser/api';
import {typedTag} from '../../extensions/notes/browser/discovery-tags';

// Lists the open note's tags. Enter in the field adds the tag; each row removes its own.
export function TagsPanel({api, note, onClose}: {api: NotesApi; note: string; onClose: () => void}) {
    const [tags, setTags] = useState<readonly string[]>([]);
    const [loaded, setLoaded] = useState(false);
    const [draft, setDraft] = useState('');
    const [error, setError] = useState('');
    const field = useRef<HTMLInputElement>(null);
    useEffect(() => { field.current?.focus() }, []);
    useEffect(() => {
        let live = true;
        api.noteTags(note).then(list => { if (live) setTags(list) }, (reason: unknown) => { if (live) setError(reason instanceof Error ? reason.message : 'Could not load tags.') }).finally(() => { if (live) setLoaded(true) });
        return () => { live = false };
    }, [api, note]);
    // A failed edit keeps the list the server last returned and shows why.
    const edit = async (action: () => Promise<unknown>): Promise<boolean> => {
        try {
            await action();
            setTags(await api.noteTags(note));
            setError('');
            if (window.parent !== window) window.parent.postMessage({channel: NOTE_TAGS_CHANNEL}, location.origin);
            return true;
        } catch (reason) {
            setError(reason instanceof Error ? reason.message : 'Could not change tags.');
            return false;
        }
    };
    const add = (event: React.FormEvent) => {
        event.preventDefault();
        const typed = draft;
        const parsed = typedTag(typed, tags);
        if ('problem' in parsed) { setError(parsed.problem); return }
        const value = parsed.tag;
        // Text typed while the save is pending belongs to the next tag, so the field is cleared only if unchanged.
        void edit(() => api.addTag(note, value)).then(saved => { if (saved) setDraft(current => current === typed ? '' : current) });
    };
    const onKeyDown = (event: React.KeyboardEvent) => {
        if (event.key !== 'Escape') return;
        event.preventDefault();
        onClose();
    };
    return <section className="note-tags" aria-label="Tags" onKeyDown={onKeyDown}>
        <form onSubmit={add}><input ref={field} aria-label="New tag" placeholder="Add a tag" value={draft} onChange={event => setDraft(event.target.value)} /></form>
        {error && <p role="alert" className="note-tags-error">{error}</p>}
        <ul>{tags.map(tag => <li key={tag}><span title={`#${tag}`}>#{tag}</span><button type="button" aria-label={`Remove tag ${tag}`} onClick={() => void edit(() => api.removeTag(note, tag))}>Remove</button></li>)}</ul>
        {loaded && tags.length === 0 && <p className="note-tags-empty">No tags</p>}
        <button type="button" onClick={onClose}>Close</button>
    </section>;
}
