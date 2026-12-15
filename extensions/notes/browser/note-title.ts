const UNTITLED = "Untitled note";

// The editable name above an open note.
export class NoteTitle {
    readonly element = document.createElement("input");
    private saving: Promise<boolean> = Promise.resolve(true);

    constructor(
        private saved: string,
        private readonly rename: (title: string) => Promise<void>,
        private readonly error: (error: unknown) => void,
        body: () => void,
    ) {
        this.element.className = "notes-title";
        this.element.setAttribute("aria-label", "Note title");
        this.element.maxLength = 240;
        this.element.placeholder = UNTITLED;
        this.element.value = saved;
        this.element.addEventListener("change", () => void this.save());
        this.element.addEventListener("paste", event => {
            const data = event.clipboardData;
            if (!data?.files.length || data.getData("text/plain")) return;
            event.preventDefault();
            this.error(new Error("Click in the note body to paste an image."));
        });
        this.element.addEventListener("keydown", event => {
            if (event.isComposing || (event.key !== "Enter" && event.key !== "Escape")) return;
            event.preventDefault();
            if (event.key === "Escape") this.element.value = this.saved;
            else void this.save();
            body();
        });
    }

    // Takes a name saved elsewhere, such as the row menu.
    set(title: string): void {
        if (this.element.value === this.saved) this.element.value = title;
        this.saved = title;
    }

    focus(): void {
        this.element.focus();
        this.element.select();
    }

    save(): Promise<boolean> {
        this.saving = this.saving.then(async () => {
            const title = this.element.value.trim() || UNTITLED;
            if (title === this.saved) {
                this.element.value = title;
                return true;
            }
            try {
                await this.rename(title);
                return true;
            } catch (error) {
                this.element.value = this.saved;
                this.error(error);
                return false;
            }
        });
        return this.saving;
    }
}
