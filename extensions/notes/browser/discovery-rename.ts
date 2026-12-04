export interface RenameRequest {
    readonly node: HTMLElement;
    readonly title: string;
    save(title: string): Promise<void>;
    error(error: unknown): void;
    done(saved: boolean, hadFocus: boolean): void;
}

// Blur saves, so a click elsewhere keeps the typed name.
export function renameInline(request: RenameRequest): HTMLInputElement {
    const { node } = request;
    const input = node.ownerDocument.createElement("input");
    input.className = "notes-rename";
    input.setAttribute("aria-label", "New name");
    input.value = request.title;
    node.before(input);
    node.hidden = true;
    input.focus();
    input.select();
    let finished = false;
    const finish = async (save: boolean): Promise<void> => {
        if (finished) return;
        finished = true;
        const hadFocus = input.ownerDocument.activeElement === input;
        const title = input.value.trim();
        let saved = false;
        try {
            if (save && title && title !== request.title) {
                await request.save(title);
                saved = true;
            }
        } catch (error) {
            request.error(error);
        } finally {
            input.remove();
            node.hidden = false;
            request.done(saved, hadFocus);
        }
    };
    input.addEventListener("blur", () => void finish(true));
    input.addEventListener("keydown", event => {
        event.stopPropagation();
        if (event.key !== "Enter" && event.key !== "Escape") return;
        event.preventDefault();
        void finish(event.key === "Enter");
    });
    return input;
}
