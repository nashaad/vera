import type { VeraAnnexDesktopContext } from "../../../src/sdk/annex-page-context.ts";

export type NoteDragDesktop = Pick<VeraAnnexDesktopContext, "startItemDrag" | "endItemDrag">;

export function attachNoteDrag(node: HTMLElement, id: string, desktop: NoteDragDesktop): void {
    node.draggable = true;
    node.addEventListener("dragstart", event => {
        const target = event.target as HTMLElement;
        if (target.closest(".notes-rename, .notes-row-more")) {
            event.preventDefault();
            return;
        }
        if (!desktop.startItemDrag(event, { type: "notes.note", id })) event.preventDefault();
    });
    node.addEventListener("dragend", event => desktop.endItemDrag(event));
}
