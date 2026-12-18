// Places a fixed popover under its anchor, flipping above when there is no room below.
export function placeUnder(popover: HTMLElement, anchor: HTMLElement, align: "start" | "end"): void {
    const box = anchor.getBoundingClientRect();
    const gap = 6;
    const width = popover.offsetWidth;
    const height = popover.offsetHeight;
    const left = align === "end" ? box.right - width : box.left;
    popover.style.left = `${Math.max(gap, Math.min(window.innerWidth - width - gap, left))}px`;
    popover.style.top = `${box.bottom + gap + height <= window.innerHeight ? box.bottom + gap : Math.max(gap, box.top - height - gap)}px`;
}
