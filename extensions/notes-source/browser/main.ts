import { noteChanges } from "../../notes/changes.ts";
import { installSyntaxStyles } from "../../notes/browser/syntax-styles.ts";
import { EditorBuffer } from "../../notes/browser/editor-buffer.ts";
import { NotesApi, type NoteContent } from "../../notes/browser/api.ts";
import { PollLoop } from "../../notes/browser/poll-loop.ts";
import { notesPalette } from "../../notes/browser/palette.ts";
import { applyPatch, SaveLoop } from "../../notes/browser/save-loop.ts";
import { installStyle } from "./styles.ts";

export const CONFLICT_NOTICE = "This note has conflicts. The stored text was kept. Open it in the Vera editor to resolve them.";

interface Context { readonly api: string }

export function mount(root: HTMLElement, context: Context): () => void {
    installStyle(root.ownerDocument);
    installSyntaxStyles(root.ownerDocument);
    const id = new URL(root.ownerDocument.defaultView!.location.href).searchParams.get("note");
    if (id === null || !/^note_[0-7][0-9A-HJKMNP-TV-Z]{25}$/.test(id)) {
        showMessage(root, "No valid note was selected. Open a note from Notes.", true);
        return () => {};
    }
    let disposed = false;
    let close: (() => void) | undefined;
    showMessage(root, "Loading note...");
    const api = new NotesApi(context.api);
    void api.read(id).then(note => {
        if (!disposed) close = open(root, api, id, note);
    }).catch(() => { if (!disposed) showMessage(root, "Notes request failed. Try reopening the note.", true); });
    return () => { disposed = true; close?.(); };
}

function showMessage(root: HTMLElement, text: string, error = false): void {
    const message = root.ownerDocument.createElement("p");
    message.className = error ? "notes-source-empty notes-source-error" : "notes-source-empty";
    message.setAttribute("role", error ? "alert" : "status");
    message.textContent = text;
    root.replaceChildren(message);
}

function open(root: HTMLElement, api: NotesApi, id: string, note: NoteContent): () => void {
    const doc = root.ownerDocument;
    const page = doc.createElement("section");
    page.className = "notes-source";
    page.setAttribute("aria-label", "Open note");
    const head = doc.createElement("div");
    head.className = "notes-source-head";
    const title = doc.createElement("h1");
    title.className = "notes-source-title";
    title.textContent = note.title;
    const status = doc.createElement("span");
    status.className = "notes-source-status";
    status.setAttribute("role", "status");
    status.textContent = "Saved";
    const notice = doc.createElement("p");
    notice.setAttribute("role", "status");
    notice.className = "notes-source-notice";
    notice.hidden = true;
    const editor = doc.createElement("div");
    editor.className = "notes-source-content";
    editor.style.cssText = notesPalette;
    head.append(title, status);
    page.append(head, notice, editor);
    root.replaceChildren(page);
    let stopped = false;
    let paneVisible = typeof IntersectionObserver === "undefined";
    const buffer = new EditorBuffer(editor, note.text, () => saver.changed(), undefined, [], { source: true });
    const saver = new SaveLoop({
        rev: note.rev, text: note.text, buffer,
        save: (rev, text) => api.save(id, rev, text),
        onStatus: (state, message) => {
            status.classList.toggle("notes-source-error", state === "error");
            status.textContent = state === "saved" ? "Saved" : state === "waiting" ? "Unsaved" : state === "saving" ? "Saving" : `Save failed: ${message ?? "Please try again."} Press Cmd+S to retry.`;
        },
        onConflicts: () => { notice.textContent = CONFLICT_NOTICE; notice.hidden = false; },
    });
    const visible = () => doc.visibilityState === "visible" && paneVisible && (typeof IntersectionObserver === "undefined" || (doc.documentElement.getBoundingClientRect().width > 0 && doc.documentElement.getBoundingClientRect().height > 0));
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
        poll: async () => {
            const base = saver.snapshot();
            const head = await api.head(id);
            if (stopped || !visible() || saver.isSaving() || saver.snapshot().rev !== base.rev || head.rev <= base.rev) return;
            if (buffer.getText() !== base.text) { await saver.saveNow(); return; }
            const changes = await api.changes(id, base.rev);
            if (stopped || !visible() || saver.isSaving() || saver.snapshot().rev !== base.rev) return;
            if (buffer.getText() !== base.text) { await saver.saveNow(); return; }
            const patch = "text" in changes ? noteChanges(base.text, changes.text) : changes.patch;
            const text = "text" in changes ? changes.text : applyPatch(base.text, patch);
            saver.receive(base.rev, changes.rev, text, () => buffer.applyRemote(patch));
        },
        onError: error => { status.classList.add("notes-source-error"); status.textContent = `Live update failed: ${error instanceof Error ? error.message : "Please try again."}`; },
    });
    const keydown = (event: KeyboardEvent) => {
        if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s") {
            event.preventDefault(); event.stopPropagation(); void saver.saveNow();
        }
    };
    root.addEventListener("keydown", keydown);
    poller.start();
    return () => {
        stopped = true;
        poller.stop();
        root.removeEventListener("keydown", keydown);
        void saver.saveNow().finally(() => { saver.stop(); buffer.destroy(); });
    };
}
