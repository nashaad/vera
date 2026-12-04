export function divider(container: HTMLElement, property: string, label: string, initial: number, minimum: number, maximum: number) {
    const grip = document.createElement("div");
    grip.className = "notes-divider";
    grip.tabIndex = 0;
    grip.setAttribute("role", "separator");
    grip.setAttribute("aria-label", label);
    grip.setAttribute("aria-orientation", "vertical");
    grip.setAttribute("aria-valuemin", String(minimum));
    grip.setAttribute("aria-valuemax", String(maximum));
    let current = initial;
    function set(value: number) {
        current = Math.min(maximum, Math.max(minimum, value));
        container.style.setProperty(property, current + "%");
        grip.setAttribute("aria-valuenow", String(Math.round(current)));
    }
    set(initial);
    grip.onpointerdown = event => {
        if(event.button !== 0) return;
        event.preventDefault();
        grip.setPointerCapture(event.pointerId);
    };
    grip.onpointermove = event => {
        if(!grip.hasPointerCapture(event.pointerId)) return;
        const bounds = container.getBoundingClientRect();
        set((event.clientX - bounds.left) / bounds.width * 100);
    };
    grip.onkeydown = event => {
        if(event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
        event.preventDefault();
        set(current + (event.key === "ArrowLeft" ? -2 : 2));
    };
    return grip;
}
