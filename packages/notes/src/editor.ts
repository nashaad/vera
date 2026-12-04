import { Compartment } from "@codemirror/state";

export { remoteChange } from "./annotations";
export const separatorCompartment = new Compartment();

export function lineSeparator(text: string): string {
    let separator: string | undefined;
    for (let index = 0; index < text.length; index++) {
        const character = text[index];
        if (character !== "\n" && character !== "\r") {
            continue;
        }
        const next = character === "\r" && text[index + 1] === "\n" ? "\r\n" : character;
        if (separator && separator !== next) {
            return "\n";
        }
        separator = next;
        if (next === "\r\n") {
            index++;
        }
    }
    return separator ?? "\n";
}
