import { isolateHistory } from "@codemirror/commands";
import { EditorView, WidgetType } from "@codemirror/view";

export interface ImageSize {
    width: number;
    height?: number;
    from: number;
}

export function imageSize(value: string): ImageSize | null {
    const match = /\|(\d{1,4})(?:x(\d{1,4}))?$/.exec(value);
    if (!match || !Number(match[1]) || (match[2] !== undefined && !Number(match[2]))) return null;
    let slashes = 0;
    for (let i = match.index - 1; i >= 0 && value[i] === "\\"; i--) slashes++;
    if (slashes % 2) return null;
    return { width: Number(match[1]), height: match[2] === undefined ? undefined : Number(match[2]), from: match.index };
}

export class SizedImage extends WidgetType {
    private cleanup: (() => void) | undefined;
    private readonly contentKey: string;
    constructor(
        readonly from: number,
        readonly source: string,
        readonly sizeFrom: number,
        readonly sizeTo: number,
        readonly element: HTMLElement,
        readonly image: HTMLImageElement,
        readonly size: ImageSize | null,
        readonly readOnly: boolean,
        readonly block = false,
    ) { super(); this.contentKey = element.outerHTML; }

    override eq(other: SizedImage): boolean {
        return this.from === other.from && this.source === other.source && this.contentKey === other.contentKey && this.readOnly === other.readOnly && this.block === other.block;
    }

    toDOM(view: EditorView): HTMLElement {
        const wrapper = document.createElement("span");
        wrapper.className = "cm-note-image-frame";
        wrapper.dataset.imageFrom = String(this.from);
        wrapper.append(this.element);
        this.image.classList.add("cm-note-image");
        if (this.size) {
            this.image.classList.add("cm-note-image-sized");
            this.image.style.width = `${this.size.width}px`;
            if (this.size.height) this.image.style.height = `${this.size.height}px`;
        }
        let container: HTMLElement = wrapper;
        if (this.block) {
            container = document.createElement("div");
            container.className = "cm-note-block-widget cm-note-block-image";
            container.append(wrapper);
            const edit = document.createElement("button");
            edit.type = "button";
            edit.className = "cm-note-edit-source";
            edit.textContent = "Edit source";
            edit.addEventListener("click", () => {
                if (!view.dom.contains(wrapper) || view.state.sliceDoc(this.from, this.from + this.source.length) !== this.source) return;
                view.dispatch({ selection: { anchor: this.from } });
                view.focus();
            });
            container.append(edit);
        }
        if (this.readOnly) return container;
        const handle = document.createElement("button");
        handle.type = "button";
        handle.className = "cm-note-image-resize";
        handle.setAttribute("aria-label", "Resize image");
        wrapper.append(handle);
        const valid = () => view.dom.contains(wrapper) && !view.state.readOnly && this.from + this.source.length <= view.state.doc.length
            && view.state.sliceDoc(this.from, this.from + this.source.length) === this.source;
        const write = (width: number | null) => {
            if (!valid()) return;
            const insert = width === null ? "" : `|${Math.max(24, Math.min(9999, Math.round(width)))}`;
            const focused = document.activeElement === handle;
            view.dispatch({ changes: { from: this.sizeFrom, to: this.sizeTo, insert }, annotations: isolateHistory.of("full") });
            if (focused) view.dom.querySelector<HTMLButtonElement>(`.cm-note-image-frame[data-image-from="${this.from}"] .cm-note-image-resize`)?.focus();
        };
        let cleanup = () => {};
        handle.addEventListener("pointerdown", event => {
            if (event.button !== 0 || !valid()) return;
            event.preventDefault();
            event.stopPropagation();
            handle.focus();
            cleanup();
            const start = event.clientX;
            const doc = view.state.doc;
            const dragValid = () => valid() && view.state.doc === doc;
            const width = this.image.getBoundingClientRect().width || this.size?.width || this.image.naturalWidth || 24;
            let next = width;
            let moved = false;
            const originalWidth = this.image.style.width;
            const originalHeight = this.image.style.height;
            const move = (event: PointerEvent) => {
                if (!dragValid()) { cleanup(); return; }
                moved = moved || event.clientX !== start;
                next = Math.max(24, Math.min(9999, Math.round(width + event.clientX - start)));
                if (moved) this.image.classList.add("cm-note-image-sized");
                this.image.style.width = `${next}px`;
                this.image.style.height = "";
            };
            const up = () => { const allowed = dragValid() && moved; cleanup(); if (allowed) write(next); };
            cleanup = () => {
                window.removeEventListener("pointermove", move);
                window.removeEventListener("pointerup", up);
                window.removeEventListener("pointercancel", cleanup);
                window.removeEventListener("blur", cleanup);
                this.image.style.width = originalWidth;
                this.image.style.height = originalHeight;
                if (!this.size) this.image.classList.remove("cm-note-image-sized");
            };
            this.cleanup = cleanup;
            window.addEventListener("pointermove", move);
            window.addEventListener("pointerup", up);
            window.addEventListener("pointercancel", cleanup);
            window.addEventListener("blur", cleanup);
        });
        handle.addEventListener("mousedown", event => { event.preventDefault(); event.stopPropagation(); });
        handle.addEventListener("click", event => event.stopPropagation());
        handle.addEventListener("keydown", event => {
            if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
            event.preventDefault();
            event.stopPropagation();
            write((this.size?.width || this.image.getBoundingClientRect().width || this.image.naturalWidth || 24) + (event.key === "ArrowRight" ? 10 : -10));
        });
        handle.addEventListener("dblclick", event => { event.preventDefault(); event.stopPropagation(); write(null); });
        return container;
    }
    override destroy(): void { this.cleanup?.(); this.cleanup = undefined; }
    override ignoreEvent(): boolean { return true; }
}
