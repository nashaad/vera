import type { NotesApi } from "./api.ts";
import { button, message, text } from "./discovery-dom.ts";

export const MAX_TAG_CHARS = 120;

// Reduces typed text to the tag name, or says why it cannot be one. A leading # is display, not part of the name.
export function typedTag(typed: string, current: readonly string[]): { readonly tag: string } | { readonly problem: string } {
    const tag = typed.trim().replace(/^#+/, "").trim();
    if (!tag) return { problem: "Type a tag name." };
    if (tag.length > MAX_TAG_CHARS) return { problem: `Tags are at most ${MAX_TAG_CHARS} characters.` };
    if (current.some(have => have.toLowerCase() === tag.toLowerCase())) return { problem: `Already tagged #${tag}.` };
    return { tag };
}

// Lists a note's tags with a remove button each, and adds one on Enter. Closing the dialog ends the edit.
export function editTags(host: HTMLElement, api: NotesApi, note: { readonly id: string; readonly title: string }, changed: () => void): void {
    const dialog = document.createElement("dialog");
    dialog.className = "notes-name-dialog";
    dialog.setAttribute("aria-label", `Tags for ${note.title}`);
    const heading = text("p", `Tags for “${note.title}”`);
    const list = document.createElement("ul");
    list.className = "notes-tag-list";
    list.setAttribute("aria-label", "Tags");
    const empty = text("p", "No tags");
    const failure = text("p", "", "notes-notice");
    failure.setAttribute("role", "alert");
    const form = document.createElement("form");
    const input = document.createElement("input");
    input.placeholder = "Add a tag";
    input.setAttribute("aria-label", "New tag");
    form.append(input);
    const footer = document.createElement("footer");
    footer.append(button("Close", () => dialog.close(), "notes-button notes-button-primary"));
    dialog.append(heading, form, failure, list, empty, footer);

    let current: readonly string[] = [];
    const show = (tags: readonly string[]): void => {
        current = tags;
        list.replaceChildren(...tags.map(tag => {
            const item = document.createElement("li");
            item.className = "notes-tag-row";
            const name = text("span", `#${tag}`, "notes-tag-name");
            name.title = `#${tag}`;
            const remove = button("Remove", () => void edit(() => api.removeTag(note.id, tag)), "notes-button");
            remove.setAttribute("aria-label", `Remove tag ${tag}`);
            item.append(name, remove);
            return item;
        }));
        empty.hidden = tags.length > 0;
    };
    const load = async (): Promise<void> => {
        show(await api.noteTags(note.id));
    };
    // A failed edit keeps the list as the server last returned it and shows why.
    const edit = async (action: () => Promise<unknown>): Promise<boolean> => {
        try {
            await action();
            failure.textContent = "";
            await load();
            changed();
            return true;
        } catch (error) {
            failure.textContent = message(error);
            return false;
        }
    };
    form.addEventListener("submit", event => {
        event.preventDefault();
        const typed = input.value;
        const parsed = typedTag(typed, current);
        if ("problem" in parsed) {
            failure.textContent = parsed.problem;
            return;
        }
        const value = parsed.tag;
        // Text typed while the save is pending belongs to the next tag, so the field is cleared only if unchanged.
        void edit(() => api.addTag(note.id, value)).then(saved => {
            if (saved && input.value === typed) input.value = "";
        });
    });
    dialog.addEventListener("close", () => dialog.remove());
    host.append(dialog);
    dialog.showModal();
    input.focus();
    void load().catch(error => { failure.textContent = message(error); });
}
