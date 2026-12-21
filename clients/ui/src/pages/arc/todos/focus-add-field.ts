// Brings the "Add a todo" field into view and focuses it.
export function focusAddField(input: HTMLInputElement | null): void {
    if (input === null) return;
    input.scrollIntoView?.({ block: "nearest" });
    input.focus();
}
