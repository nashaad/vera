// A tablist with a roving tab stop: Tab reaches the chosen segment, arrows move between them.
export class Segmented<T extends string> {
    readonly element = document.createElement("div");
    private readonly segments: HTMLButtonElement[] = [];
    private current: T;

    constructor(label: string, options: readonly (readonly [T, string])[], private readonly changed: (value: T) => void) {
        this.element.className = "notes-segmented";
        this.element.setAttribute("role", "tablist");
        this.element.setAttribute("aria-label", label);
        this.current = options[0]![0];
        for (const [value, text] of options) {
            const segment = document.createElement("button");
            segment.type = "button";
            segment.setAttribute("role", "tab");
            segment.dataset.value = value;
            segment.textContent = text;
            segment.addEventListener("click", () => this.choose(value));
            segment.addEventListener("keydown", event => this.key(event));
            this.segments.push(segment);
        }
        this.element.append(...this.segments);
        this.paint();
    }

    get value(): T {
        return this.current;
    }

    private choose(value: T): void {
        if (value === this.current) return;
        this.current = value;
        this.paint();
        this.changed(value);
    }

    private key(event: KeyboardEvent): void {
        const at = this.segments.findIndex(segment => segment.dataset.value === this.current);
        const last = this.segments.length - 1;
        const next = event.key === "ArrowRight" ? (at === last ? 0 : at + 1)
            : event.key === "ArrowLeft" ? (at === 0 ? last : at - 1)
            : event.key === "Home" ? 0
            : event.key === "End" ? last
            : -1;
        if (next < 0) return;
        event.preventDefault();
        const segment = this.segments[next]!;
        this.choose(segment.dataset.value as T);
        segment.focus();
    }

    private paint(): void {
        for (const segment of this.segments) {
            const chosen = segment.dataset.value === this.current;
            segment.setAttribute("aria-selected", String(chosen));
            segment.tabIndex = chosen ? 0 : -1;
        }
    }
}
