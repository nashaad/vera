interface TitleSelection {
    readonly start: number;
    readonly end: number;
    readonly direction: "forward" | "backward" | "none";
}

export class TitleFocus {
    private readonly document: Document;
    private selection: TitleSelection | undefined;

    constructor(private readonly title: HTMLInputElement) {
        this.document = title.ownerDocument;
        title.addEventListener("focusout", this.onTitleFocusOut);
    }

    capture(): void {
        if (this.document.activeElement === this.title) this.remember();
    }

    restore(): void {
        const selection = this.selection;
        this.clear();
        const active = this.document.activeElement;
        if (!selection || !this.title.isConnected || this.title.disabled || !this.document.hasFocus()) return;
        if (active !== this.document.body && active !== this.document.documentElement && active !== this.title && !this.isAction(active)) return;
        this.title.focus({ preventScroll: true });
        this.title.setSelectionRange(selection.start, selection.end, selection.direction);
    }

    destroy(): void {
        this.title.removeEventListener("focusout", this.onTitleFocusOut);
        this.clear();
    }

    private remember(): void {
        if (this.selection === undefined) {
            this.document.addEventListener("focusin", this.onFocusIn);
            this.document.addEventListener("pointerdown", this.onPointerDown, true);
            this.document.addEventListener("keydown", this.onKeyDown, true);
        }
        this.selection = {
            start: this.title.selectionStart ?? 0,
            end: this.title.selectionEnd ?? 0,
            direction: this.title.selectionDirection ?? "none",
        };
    }

    private clear(): void {
        if (this.selection === undefined) return;
        this.selection = undefined;
        this.document.removeEventListener("focusin", this.onFocusIn);
        this.document.removeEventListener("pointerdown", this.onPointerDown, true);
        this.document.removeEventListener("keydown", this.onKeyDown, true);
    }

    private isAction(target: EventTarget | null): boolean {
        if (!(target instanceof Element)) return false;
        const page = this.title.closest(".notes-page");
        return page !== null && page.contains(target) && target.closest(".notes-button-primary, .notes-editor-picker, .notes-upload-tools") !== null;
    }

    private readonly onTitleFocusOut = (event: FocusEvent): void => {
        if (this.isAction(event.relatedTarget)) this.remember();
    };

    private readonly onFocusIn = (event: FocusEvent): void => {
        if (event.target === this.title || !this.isAction(event.target)) this.clear();
    };

    private readonly onPointerDown = (event: PointerEvent): void => {
        if (event.target !== this.title && !this.isAction(event.target)) this.clear();
    };

    private readonly onKeyDown = (event: KeyboardEvent): void => {
        if (event.key === "Escape") this.clear();
    };
}
