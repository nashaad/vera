import type { ThreadBrief } from "./model.ts";

// The host appends this line to the brief's text; the card shows the path as a chip instead.
export function briefBody(text: string, brief: ThreadBrief): string {
    const line = `Project description: ${brief.descriptionPath}`;
    if (text === line) return "";
    return text.endsWith(`\n${line}`) ? text.slice(0, -(line.length + 1)).trimEnd() : text;
}

// Only the project's description file gets a chip. A stored message can name any path, so other files show no chip.
export function openableDescriptionPath(brief: ThreadBrief): string | undefined {
    const name = brief.descriptionPath.split(/[\\/]/).at(-1);
    return name === "description.md" ? brief.descriptionPath : undefined;
}
