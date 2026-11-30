import { noteChanges } from "../../notes/changes.ts";
import { installSyntaxStyles } from "../../notes/browser/syntax-styles.ts";
import { EditorBuffer } from "../../notes/browser/editor-buffer.ts";
import { NotesApi, NotesOfflineError, OFFLINE_MESSAGE, type NoteContent } from "../../notes/browser/api.ts";
import { PollLoop } from "../../notes/browser/poll-loop.ts";
import { notesPalette } from "../../notes/browser/palette.ts";
import { applyPatch, SaveLoop } from "../../notes/browser/save-loop.ts";
import { saveErrorMessage } from "../../notes/browser/save-error.ts";

export const CONFLICT_NOTICE = "This note has conflicts. The stored text was kept. Open it in the Vera editor to resolve them.";

interface Context { readonly api: string }

export function mount(root: HTMLElement, context: Context): () => void {
    installSyntaxStyles(root.ownerDocument);
    const id = new URL(root.ownerDocument.defaultView!.location.href).searchParams.get("note");
    if (id === null || !/^note_[0-7][0-9A-HJKMNP-TV-Z]{25}$/.test(id)) {
        root.textContent = "No valid note was selected.";
        return () => {};
    }
    let disposed = false;
    let close: (() => void) | undefined;
    root.textContent = "Loading";
    const api = new NotesApi(context.api);
    void api.read(id).then(note => {
        if (!disposed) close = open(root, api, id, note);
    }).catch(() => { if (!disposed) root.textContent = "Notes request failed."; });
    return () => { disposed = true; close?.(); };
}

function open(root: HTMLElement, api: NotesApi, id: string, note: NoteContent): () => void {
    const doc = root.ownerDocument;
    const title = doc.createElement("h1");
    title.textContent = note.title;
    const status = doc.createElement("p");
    status.setAttribute("role", "status");
    status.textContent = "Saved";
    const notice = doc.createElement("p");
    notice.setAttribute("role", "status");
    notice.hidden = true;
    const editor = doc.createElement("div");
    editor.style.cssText = notesPalette;
    root.replaceChildren(title, status, notice, editor);
    let stopped = false;
    let suspended = false;
    let paneVisible = typeof IntersectionObserver === "undefined";
    let liveError = false;
    const buffer = new EditorBuffer(editor, note.text, () => saver.changed(), undefined, [], { source: true });
    const saver = new SaveLoop({
        rev: note.rev, text: note.text, buffer,
        save: (rev, text, updates, editor, signal) => api.save(id, rev, text, updates, editor, signal),
        saveLeaving: (rev, leaving, updates, editor, signal) => api.saveLeaving(id, rev, leaving, updates, editor, signal),
        onStatus: (state, message) => { status.textContent = state === "saved" ? "Saved" : state === "waiting" ? "Unsaved" : state === "saving" ? "Saving" : message === OFFLINE_MESSAGE ? OFFLINE_MESSAGE : saveErrorMessage(message, navigator.platform); },
        onConflicts: () => { notice.textContent = CONFLICT_NOTICE; notice.hidden = false; },
    });
    const visible = () => doc.visibilityState === "visible" && paneVisible && (typeof IntersectionObserver === "undefined" || (doc.documentElement.getBoundingClientRect().width > 0 && doc.documentElement.getBoundingClientRect().height > 0));
    const onPollError = (error: unknown) => {
        if (saver.isOffline()) return;
        liveError = true;
        status.textContent = error instanceof NotesOfflineError ? OFFLINE_MESSAGE : `Live update failed: ${error instanceof Error ? error.message : "Please try again."}`;
    };
    const poll = async () => {
        const base = saver.snapshot();
        const head = await api.head(id);
        if (stopped || !visible() || saver.isSaving() || saver.snapshot().rev !== base.rev) return;
        if (liveError && !saver.isOffline()) {
            liveError = false;
            status.textContent = buffer.getText() === base.text ? "Saved" : "Unsaved";
        }
        if (head.rev <= base.rev) return;
        if (buffer.getText() !== base.text) { await saver.saveForPoll(); return; }
        const changes = await api.changes(id, base.rev);
        if (stopped || !visible() || saver.isSaving() || saver.snapshot().rev !== base.rev) return;
        if (buffer.getText() !== base.text) { await saver.saveForPoll(); return; }
        const patch = "text" in changes ? noteChanges(base.text, changes.text) : changes.patch;
        const text = "text" in changes ? changes.text : applyPatch(base.text, patch);
        saver.receive(base.rev, changes.rev, text, () => buffer.applyRemote(patch));
    };
    const poller = new PollLoop({
        isSaving: () => saver.isSaving(),
        isVisible: visible,
        subscribeVisibility: listener => {
            doc.addEventListener("visibilitychange", listener);
            const observer = typeof IntersectionObserver === "undefined" ? undefined : new IntersectionObserver(entries => {
                const entry = entries.find(item => item.target === doc.documentElement);
                if (entry && paneVisible !== entry.isIntersecting) { paneVisible = entry.isIntersecting; listener(); }
            });
            observer?.observe(doc.documentElement);
            return () => { observer?.disconnect(); doc.removeEventListener("visibilitychange", listener); };
        },
        poll,
        onError: onPollError,
    });
    const keydown = (event: KeyboardEvent) => {
        if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s") {
            event.preventDefault(); event.stopPropagation(); void saver.saveNow();
        }
    };
    const hidden = () => { if (doc.visibilityState === "hidden") void saver.saveNow(); };
    const leave = () => { suspended = true; saver.leave(); };
    const resume = (event: PageTransitionEvent) => {
        if (!event.persisted) return;
        suspended = false;
        saver.resume();
        const base = saver.snapshot();
        if (buffer.getText() !== base.text) saver.changed();
        poller.visibilityChanged();
        void (async () => {
            let held = base;
            while (!stopped && !suspended) {
                const wasSaving = saver.isSaving();
                const head = await api.read(id, true);
                if (stopped || suspended) return;
                const saving = saver.isSaving();
                if (saving) await saver.waitForPending();
                if (stopped || suspended) return;
                if (wasSaving || saving || saver.isSaving() || saver.snapshot().rev !== held.rev) {
                    held = saver.snapshot();
                    continue;
                }
                if (head.rev <= held.rev) return;
                if (buffer.getText() !== held.text) { await saver.saveNow(); return; }
                saver.receive(held.rev, head.rev, head.text, () => buffer.applyRemote(noteChanges(held.text, head.text)));
                return;
            }
        })().catch(error => { if (!stopped) onPollError(error); });
    };
    root.addEventListener("keydown", keydown);
    doc.addEventListener("visibilitychange", hidden);
    doc.defaultView?.addEventListener("pagehide", leave);
    doc.defaultView?.addEventListener("pageshow", resume);
    poller.start();
    return () => {
        stopped = true;
        poller.stop();
        root.removeEventListener("keydown", keydown);
        doc.removeEventListener("visibilitychange", hidden);
        doc.defaultView?.removeEventListener("pagehide", leave);
        doc.defaultView?.removeEventListener("pageshow", resume);
        saver.leave();
        saver.stop();
        buffer.destroy();
    };
}
