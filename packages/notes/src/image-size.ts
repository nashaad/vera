import { isolateHistory } from "@codemirror/commands";
import { EditorView, WidgetType } from "@codemirror/view";
import { clearStaleImageFailures, imageFailure, recordImageFailure } from "./image-failures";

export interface ImageLoad {
    readonly failed: boolean;
}

export interface ImageResolver {
    (src: string, alt: string, load: ImageLoad): HTMLElement | null;
}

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

interface MountedImage {
    widget: SizedImage;
    readonly image: HTMLImageElement | null;
    cleanup: () => void;
}

const mountedImages = new WeakMap<HTMLElement, MountedImage>();

export class SizedImage extends WidgetType {
    constructor(
        readonly source: string,
        readonly from: number,
        readonly fromOffset: number,
        readonly sizeFrom: number,
        readonly sizeTo: number,
        readonly src: string,
        readonly alt: string,
        readonly version: string | number,
        readonly size: ImageSize | null,
        readonly readOnly: boolean,
        readonly block: boolean,
        readonly resolve?: ImageResolver,
    ) { super(); }

    override eq(other: SizedImage): boolean {
        return this.source === other.source && this.fromOffset === other.fromOffset && this.sameImage(other);
    }

    private sameImage(other: SizedImage): boolean {
        return this.src === other.src && this.alt === other.alt && this.version === other.version
            && this.readOnly === other.readOnly && this.block === other.block && this.resolve === other.resolve;
    }

    override updateDOM(dom: HTMLElement): boolean {
        const mounted = mountedImages.get(dom);
        if (!mounted || !this.sameImage(mounted.widget)) return false;
        mounted.widget = this;
        if (mounted.image) this.setSize(mounted.image);
        return true;
    }

    private setSize(image: HTMLImageElement): void {
        image.classList.toggle("cm-note-image-sized", this.size !== null);
        image.style.width = this.size ? `${this.size.width}px` : "";
        image.style.height = this.size?.height ? `${this.size.height}px` : "";
    }

    toDOM(view: EditorView): HTMLElement {
        const wrapper = document.createElement("span");
        wrapper.className = "cm-note-image-frame";
        const failure = imageFailure(view.state, this.from, this.src, this.version);
        if (failure.stale.length) queueMicrotask(() => {
            if (view.dom.isConnected) view.dispatch({ effects: clearStaleImageFailures(failure.stale) });
        });
        let element = this.resolve?.(this.src, this.alt, { failed: failure.failed });
        if (!element) {
            const image = document.createElement("img");
            image.alt = this.alt;
            image.src = this.src;
            element = image;
        }
        const image = element.tagName === "IMG" ? element as HTMLImageElement : element.querySelector("img");
        wrapper.append(element);
        if (image) {
            image.classList.add("cm-note-image");
            this.setSize(image);
        }
        let container: HTMLElement = wrapper;
        if (this.block) {
            container = document.createElement("div");
            container.className = "cm-note-block-widget cm-note-block-image";
            container.append(wrapper);
        }
        const mounted: MountedImage = { widget: this, image, cleanup: () => {} };
        mountedImages.set(container, mounted);
        const position = (): number | undefined => {
            if (!view.dom.contains(container)) return undefined;
            const from = view.posAtDOM(container) + mounted.widget.fromOffset;
            return from + mounted.widget.source.length <= view.state.doc.length
                && view.state.sliceDoc(from, from + mounted.widget.source.length) === mounted.widget.source ? from : undefined;
        };
        image?.addEventListener("error", () => {
            const from = position();
            if (from === undefined) return;
            const widget = mounted.widget;
            view.dispatch({ effects: recordImageFailure.of({ from, to: from + widget.source.length, src: widget.src, version: widget.version }) });
        });
        if (this.block) {
            const edit = document.createElement("button");
            edit.type = "button";
            edit.className = "cm-note-edit-source";
            edit.textContent = "Edit source";
            edit.addEventListener("click", () => {
                const from = position();
                if (from === undefined) return;
                view.dispatch({ selection: { anchor: from } });
                view.focus();
            });
            container.append(edit);
        }
        if (this.readOnly || !image) return container;
        const handle = document.createElement("button");
        handle.type = "button";
        handle.className = "cm-note-image-resize";
        handle.setAttribute("aria-label", "Resize image");
        wrapper.append(handle);
        const valid = () => !view.state.readOnly && position() !== undefined;
        const write = (width: number | null) => {
            const from = position();
            if (from === undefined || view.state.readOnly) return;
            const widget = mounted.widget;
            const insert = width === null ? "" : `|${Math.max(24, Math.min(9999, Math.round(width)))}`;
            const focused = document.activeElement === handle;
            view.dispatch({ changes: { from: from + widget.sizeFrom, to: from + widget.sizeTo, insert }, annotations: isolateHistory.of("full") });
            if (focused && handle.isConnected) handle.focus();
        };
        handle.addEventListener("pointerdown", event => {
            if (event.button !== 0 || !valid()) return;
            event.preventDefault();
            event.stopPropagation();
            handle.focus();
            mounted.cleanup();
            const start = event.clientX;
            const doc = view.state.doc;
            const dragValid = () => valid() && view.state.doc === doc;
            const width = image.getBoundingClientRect().width || mounted.widget.size?.width || image.naturalWidth || 24;
            let next = width;
            let moved = false;
            const originalWidth = image.style.width;
            const originalHeight = image.style.height;
            const wasSized = mounted.widget.size !== null;
            const move = (event: PointerEvent) => {
                if (!dragValid()) { mounted.cleanup(); return; }
                moved = moved || event.clientX !== start;
                next = Math.max(24, Math.min(9999, Math.round(width + event.clientX - start)));
                if (moved) image.classList.add("cm-note-image-sized");
                image.style.width = `${next}px`;
                image.style.height = "";
            };
            const up = () => { const allowed = dragValid() && moved; mounted.cleanup(); if (allowed) write(next); };
            const cleanup = () => {
                window.removeEventListener("pointermove", move);
                window.removeEventListener("pointerup", up);
                window.removeEventListener("pointercancel", cleanup);
                window.removeEventListener("blur", cleanup);
                image.style.width = originalWidth;
                image.style.height = originalHeight;
                if (!wasSized) image.classList.remove("cm-note-image-sized");
                mounted.cleanup = () => {};
            };
            mounted.cleanup = cleanup;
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
            write((mounted.widget.size?.width || image.getBoundingClientRect().width || image.naturalWidth || 24) + (event.key === "ArrowRight" ? 10 : -10));
        });
        handle.addEventListener("dblclick", event => { event.preventDefault(); event.stopPropagation(); write(null); });
        return container;
    }
    override destroy(dom: HTMLElement): void { mountedImages.get(dom)?.cleanup(); mountedImages.delete(dom); }
    override ignoreEvent(): boolean { return true; }
}
