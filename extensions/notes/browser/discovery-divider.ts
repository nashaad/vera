export interface DividerOptions {
    readonly container: HTMLElement;
    readonly property: string;
    readonly label: string;
    readonly unit: "px" | "%";
    readonly initial: number;
    readonly minimum: number;
    readonly maximum: number;
    // Called once when a drag ends and after each arrow key, never during a drag.
    readonly changed: (value: number) => void;
}

export interface Divider {
    readonly element: HTMLElement;
    set(value: number): void;
}

const PIXEL_CAP_SHARE = 0.78;
const ARROW_STEP = { "%": 2, px: 16 } as const;

export function divider(options: DividerOptions): Divider {
    const { container, unit, minimum, maximum } = options;
    const grip = document.createElement("div");
    grip.className = "notes-divider";
    grip.tabIndex = 0;
    grip.setAttribute("role", "separator");
    grip.setAttribute("aria-label", options.label);
    grip.setAttribute("aria-orientation", "vertical");
    grip.setAttribute("aria-valuemin", String(minimum));
    grip.setAttribute("aria-valuemax", String(maximum));
    let current = options.initial;
    let dragging = false;
    function clamp(value: number): number {
        return Math.min(maximum, Math.max(minimum, value));
    }
    function paint(value: number): void {
        current = clamp(value);
        container.style.setProperty(options.property, `${current}${unit}`);
        grip.setAttribute("aria-valuenow", String(Math.round(current)));
        grip.setAttribute("aria-valuetext", `${Math.round(current)} ${unit === "px" ? "pixels" : "percent"}`);
    }
    function fromPointer(clientX: number): number {
        const bounds = container.getBoundingClientRect();
        if (unit === "%") return (clientX - bounds.left) / bounds.width * 100;
        const widest = Math.min(maximum, bounds.width * PIXEL_CAP_SHARE);
        return Math.min(widest, clientX - bounds.left);
    }
    paint(options.initial);
    grip.addEventListener("pointerdown", (event: PointerEvent) => {
        if (event.button !== 0) return;
        event.preventDefault();
        dragging = true;
        grip.setPointerCapture(event.pointerId);
    });
    grip.addEventListener("pointermove", (event: PointerEvent) => {
        if (!dragging) return;
        paint(fromPointer(event.clientX));
    });
    const endDrag = (event: PointerEvent): void => {
        if (!dragging) return;
        dragging = false;
        if (grip.hasPointerCapture(event.pointerId)) grip.releasePointerCapture(event.pointerId);
        options.changed(current);
    };
    grip.addEventListener("pointerup", endDrag);
    grip.addEventListener("pointercancel", endDrag);
    grip.addEventListener("keydown", (event: KeyboardEvent) => {
        if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
        event.preventDefault();
        const step = ARROW_STEP[unit] * (event.key === "ArrowLeft" ? -1 : 1);
        paint(current + step);
        options.changed(current);
    });
    return { element: grip, set: paint };
}
