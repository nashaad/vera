// A Reset or Remove button disappears once its entry is cleared, so focus moves on before it goes.

export function focusRowMenu(button: HTMLElement): void {
    const menu = button.parentElement?.querySelector<HTMLElement>(".tools-menu-button:not(:disabled)");
    const groupToggle = button.closest(".tools-group")?.querySelector<HTMLElement>(".tools-toggle");
    (menu ?? groupToggle)?.focus();
}

export function focusNextRemove(button: HTMLElement): void {
    const row = button.closest(".tools-unknown-row");
    const nearby = [row?.nextElementSibling, row?.previousElementSibling]
        .map((sibling) => sibling?.querySelector<HTMLElement>(".tools-remove"))
        .find((found) => found instanceof HTMLElement);
    const search = button.ownerDocument.querySelector<HTMLElement>(".tools-search");
    (nearby ?? search)?.focus();
}
