import type { VeraAnnexDesktopContext } from "../../../src/sdk/annex-page-context.ts";

interface DraftChip {
    readonly label: string;
    readonly draft: (title: string) => string;
}

const DRAFT_CHIPS: readonly DraftChip[] = [
    { label: "Capture an idea", draft: (title) => `Help me capture an idea in my note "${title}".` },
    { label: "Save an observation", draft: (title) => `Help me save an observation in my note "${title}".` },
    { label: "Develop this later", draft: (title) => `Help me develop my note "${title}" later.` },
    { label: "Turn it into a brief", draft: (title) => `Help me turn my note "${title}" into a brief.` },
];

export function createDraftChips(desktop: VeraAnnexDesktopContext, title: () => string): {
    readonly element: HTMLElement;
    readonly destroy: () => void;
} {
    const element = document.createElement("div");
    element.className = "notes-draft-chips";
    element.setAttribute("role", "group");
    element.setAttribute("aria-label", "Draft about this note");
    element.hidden = true;
    for (const chip of DRAFT_CHIPS) {
        const button = document.createElement("button");
        button.type = "button";
        button.textContent = chip.label;
        button.addEventListener("click", () => desktop.offerDraft(chip.draft(title())));
        element.append(button);
    }
    const destroy = desktop.subscribeDraftAvailability((available) => {
        element.hidden = !available;
    });
    return { element, destroy };
}
