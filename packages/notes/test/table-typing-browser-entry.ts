import "../../../test/extensions/notes/note-view-typing-browser-entry";
import { EditorBuffer } from "../../../extensions/notes/browser/editor-buffer";
import { installStyle } from "../../../extensions/notes/browser/styles";
import { applyRemoteChange, getText, mountEditor } from "../src/index";
import { tableSource } from "../src/table-state";
import { EditorView } from "@codemirror/view";

interface SourceTransition {
    before: boolean;
    after: boolean;
    docChanged: boolean;
}

interface TypingHarness {
    mount(text: string, surface: "package" | "buffer"): void;
    text(): string;
    select(position: number): void;
    jump(position: number): void;
    selection(): { anchor: number; head: number };
    transitions(): SourceTransition[];
    remote(from: number, to: number, insert: string): void;
    save(): void;
}

declare global {
    interface Window { tableTyping: TypingHarness; }
}

installStyle();

let view: EditorView;
let buffer: EditorBuffer | undefined;
let transitions: SourceTransition[] = [];
const watchSource = EditorView.updateListener.of(update => {
    for (const transaction of update.transactions) {
        const before = !!transaction.startState.field(tableSource, false);
        const after = !!transaction.state.field(tableSource, false);
        if (before !== after || transaction.docChanged) transitions.push({ before, after, docChanged: transaction.docChanged });
    }
});
window.tableTyping = {
    mount(text, surface) {
        if (buffer) buffer.destroy();
        else view?.destroy();
        const parent = document.getElementById("editor")!;
        parent.replaceChildren();
        transitions = [];
        const imageResolver = (_src: string, alt: string) => {
            const image = document.createElement("img");
            image.alt = alt;
            image.src = "data:image/gif;base64,R0lGODlhAQABAAAAACw=";
            return image;
        };
        const resolveEmbed = (target: string) => {
            const embed = document.createElement("div");
            embed.textContent = target;
            return embed;
        };
        const widgets = { custom: ({ source }: { source: string }) => {
            const widget = document.createElement("div");
            widget.textContent = source;
            return widget;
        } };
        const resolveImageEmbed = (_target: string) => {
            const image = imageResolver("", "Bird");
            return { element: image, image };
        };
        const options = { imageResolver, resolveEmbed, resolveImageEmbed, widgets };
        buffer = surface === "buffer" ? new EditorBuffer(parent, text, () => {}, undefined, [watchSource], options) : undefined;
        view = buffer?.view ?? mountEditor(parent, { text, ...options, extensions: [watchSource] });
    },
    text: () => getText(view),
    select(position) {
        view.dispatch({ selection: { anchor: position } });
        view.focus();
    },
    jump(position) {
        view.dispatch({ selection: { anchor: position }, effects: EditorView.scrollIntoView(position, { y: "center" }) });
        view.focus();
    },
    selection() {
        const { anchor, head } = view.state.selection.main;
        return { anchor, head };
    },
    transitions: () => transitions.slice(),
    remote(from, to, insert) { applyRemoteChange(view, [{ from, to, insert }]); },
    save() { buffer?.beginSave(); buffer?.endSave(); },
};
