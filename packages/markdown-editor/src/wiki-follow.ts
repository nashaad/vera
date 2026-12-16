import { syntaxTree } from "@codemirror/language";
import { Prec, type EditorState, type Extension } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { wikiDisplays } from "./inline-markup";

export interface WikiLinkAt {
    // The text between the brackets, such as `Title#^id|label`.
    readonly target: string;
    readonly from: number;
    readonly to: number;
}

export interface WikiFollowOptions {
    readonly newTab: boolean;
}

const skipped = ["FencedCode", "CodeBlock", "InlineCode", "Link"];

function inCode(state: EditorState, at: number): boolean {
    for (let node = syntaxTree(state).resolveInner(at, 1) as ReturnType<ReturnType<typeof syntaxTree>["resolveInner"]> | null; node; node = node.parent) {
        if (skipped.includes(node.name) && !(node.name === "Link" && node.from >= at)) return true;
    }
    return false;
}

export function wikiLinkAt(state: EditorState, pos: number): WikiLinkAt | null {
    const line = state.doc.lineAt(pos);
    for (const link of wikiDisplays(line.text)) {
        const from = line.from + link.from;
        const to = line.from + link.to;
        if (pos < from || pos > to) continue;
        if (inCode(state, from)) return null;
        return { target: line.text.slice(link.from + 2, link.to - 2), from, to };
    }
    return null;
}

// A click on a rendered link follows it. A cursor already inside the link keeps the click for editing its markup.
export function wikiFollow(onFollow: (target: string, options: WikiFollowOptions) => void): Extension {
    // Highest precedence: a selection handler that takes the mousedown first would reveal the markup instead.
    return Prec.highest(EditorView.domEventHandlers({
        mousedown(event, view) {
            if (event.button !== 0 || event.shiftKey || event.altKey) return false;
            // Hit-test the element: a coordinate lookup also matches the empty space after a line-final link.
            const label = (event.target as Element | null)?.closest?.(".cm-md-wiki");
            if (!label) return false;
            const link = wikiLinkAt(view.state, view.posAtDOM(label, 0));
            if (!link) return false;
            const main = view.state.selection.main;
            if (main.from <= link.to && main.to >= link.from) return false;
            event.preventDefault();
            const window = view.dom.ownerDocument.defaultView!;
            const { clientX: x, clientY: y } = event;
            const doc = view.state.doc;
            const cleanup = () => {
                window.removeEventListener("mouseup", up, true);
                window.removeEventListener("blur", cleanup);
            };
            const up = (end: MouseEvent) => {
                if (end.button !== 0) return;
                cleanup();
                if (view.state.doc !== doc || !view.dom.isConnected) return;
                if (Math.hypot(end.clientX - x, end.clientY - y) < 3) {
                    onFollow(link.target, { newTab: end.metaKey || end.ctrlKey });
                    return;
                }
                // The press was taken from the editor, so a drag has to make its own selection.
                view.focus();
                view.dispatch({
                    selection: {
                        anchor: view.posAtCoords({ x, y }, false),
                        head: view.posAtCoords({ x: end.clientX, y: end.clientY }, false),
                    },
                    userEvent: "select.pointer",
                });
            };
            window.addEventListener("mouseup", up, true);
            window.addEventListener("blur", cleanup);
            return true;
        },
    }));
}
