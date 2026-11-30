import {
    defaultKeymap,
    deleteCharBackwardStrict,
    history,
    historyKeymap,
    insertNewline,
} from "@codemirror/commands";
import { htmlLanguage } from "@codemirror/lang-html";
import { markdown } from "@codemirror/lang-markdown";
import { LanguageSupport } from "@codemirror/language";
import { Compartment, EditorState, Prec, type Extension } from "@codemirror/state";
import { EditorView, keymap } from "@codemirror/view";
import { GFM } from "@lezer/markdown";
import { remoteChange } from "./annotations";
import { codeHighlighting } from "./code-highlighting";
import { codeLanguage } from "./code-languages";
import { livePreview, type PreviewOptions } from "./preview";

export interface EditorOptions extends PreviewOptions {
    text: string;
    onChange?: (text: string) => void;
    readOnly?: boolean;
    source?: boolean;
    extensions?: readonly Extension[];
}

export interface MountEditorOptions extends EditorOptions {
    text: string;
}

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

export function notesExtensions(options: EditorOptions): Extension {
    const onChange = options.onChange;
    return [
        separatorCompartment.of(EditorState.lineSeparator.of(lineSeparator(options.text))),
        EditorState.readOnly.of(options.readOnly ?? false),
        EditorView.editable.of(!options.readOnly),
        EditorState.allowMultipleSelections.of(true),
        history(),
        markdown({ extensions: [GFM], codeLanguages: codeLanguage, addKeymap: false, htmlTagLanguage: new LanguageSupport(htmlLanguage) }),
        codeHighlighting,
        Prec.highest(keymap.of([
            { key: "Enter", run: insertNewline },
            { key: "Backspace", run: deleteCharBackwardStrict },
        ])),
        keymap.of([...historyKeymap, ...defaultKeymap]),
        EditorView.lineWrapping,
        options.source ? [] : livePreview(options),
        onChange ? EditorView.updateListener.of((update) => {
            if (update.transactions.some((transaction) =>
                transaction.docChanged && !transaction.annotation(remoteChange)
            )) {
                onChange(getText(update.view));
            }
        }) : [],
        options.extensions ?? [],
    ];
}

export function mountEditor(parent: HTMLElement, options: MountEditorOptions): EditorView {
    return new EditorView({
        parent,
        state: EditorState.create({
            doc: options.text,
            extensions: notesExtensions(options),
        }),
    });
}

export function getText(view: EditorView): string {
    return view.state.sliceDoc();
}
