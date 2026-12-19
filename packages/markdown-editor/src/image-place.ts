// An image reference inside code, an HTML block or a link address is saved as plain text:
// the picture never shows and its stored file is let go.

import { ensureSyntaxTree, syntaxTree } from "@codemirror/language";
import type { EditorState, Line } from "@codemirror/state";
import type { SyntaxNode, Tree } from "@lezer/common";

const LITERAL_BLOCKS = new Set(["FencedCode", "CodeBlock", "HTMLBlock", "CommentBlock", "ProcessingInstructionBlock"]);
// Text touching a table becomes one of its rows or columns.
const UNSPLIT_BLOCKS = new Set([...LITERAL_BLOCKS, "LinkReference", "Table"]);
// Only a blank line ends these, so text put on the line under one would join it.
const BLOCKS_ENDED_BY_BLANK = new Set(["HTMLBlock", "Table"]);
const UNSPLIT_SPANS = new Set(["InlineCode", "Link", "Image", "Autolink", "URL", "HTMLTag", "Comment", "Escape", "Entity"]);
const PARSE_BUDGET_MS = 100;

export interface ImagePlace {
    readonly at: number;
    // Text that keeps the reference apart from what it is put beside.
    readonly before: string;
    readonly after: string;
}

// True when the text from one offset to the other sits inside code or an HTML block.
export function isLiteralText(state: EditorState, from: number, to: number): boolean {
    const literal = findNode(syntaxTree(state), from, to, (node) =>
        (node.name === "InlineCode" || LITERAL_BLOCKS.has(node.name)) && node.from <= from && node.to >= to);
    return literal !== undefined;
}

// Where an image meant for `at` goes when it would be lost or break the text there; undefined when `at` is fine.
export function imagePlaceNear(state: EditorState, at: number): ImagePlace | undefined {
    const beside = isInTableCell(state, at) ? undefined : placeBesideBlock(state, at);
    return beside ?? placeAfterSpan(state, at);
}

// A cell can hold an image, as long as it goes between the bars of its row.
function isInTableCell(state: EditorState, at: number): boolean {
    const line = state.doc.lineAt(at);
    const row = findNode(fullTree(state), line.from, line.to, (node) => node.name === "TableHeader" || node.name === "TableRow");
    const column = at - line.from;
    return row !== undefined && line.text.slice(0, column).includes("|") && line.text.slice(column).includes("|");
}

// Outside the code block, HTML block, link definition or table on the line of `at`.
export function placeBesideBlock(state: EditorState, at: number): ImagePlace | undefined {
    const tree = fullTree(state);
    const line = state.doc.lineAt(at);
    const block = findNode(tree, line.from, line.to, (node) => UNSPLIT_BLOCKS.has(node.name)) ?? blockJoinedFromBelow(state, tree, line);
    if (!block) return undefined;
    // An unclosed fence runs to the end of the text, so only the line above it is outside.
    const unclosed = block.name === "FencedCode" && block.getChildren("CodeMark").length < 2;
    if (unclosed) return { at: state.doc.lineAt(block.from).from, before: "", after: "\n\n" };
    return { at: state.doc.lineAt(block.to).to, before: "\n\n", after: "" };
}

// After the inline code, link or address that holds `at`.
export function placeAfterSpan(state: EditorState, at: number): ImagePlace | undefined {
    const tree = fullTree(state);
    const span = findNode(tree, at, at, (node) => UNSPLIT_SPANS.has(node.name) && node.from < at && node.to > at);
    if (span && span.name !== "URL") return { at: span.to, before: "", after: "" };
    // A bare address takes in whatever touches its end, so a space closes it.
    const address = findNode(tree, at, at, (node) => node.name === "URL" && node.from < at && node.to >= at);
    return address && { at: address.to, before: " ", after: "" };
}

// The block that text put on this blank line would become part of.
function blockJoinedFromBelow(state: EditorState, tree: Tree, line: Line): SyntaxNode | undefined {
    if (line.number === 1 || line.text.trim() !== "") return undefined;
    const above = state.doc.line(line.number - 1);
    return findNode(tree, above.from, above.to, (node) => BLOCKS_ENDED_BY_BLANK.has(node.name));
}

function fullTree(state: EditorState): Tree {
    return ensureSyntaxTree(state, state.doc.length, PARSE_BUDGET_MS) ?? syntaxTree(state);
}

// The outermost match, because the tree is walked from the outside in.
function findNode(tree: Tree, from: number, to: number, matches: (node: SyntaxNode) => boolean): SyntaxNode | undefined {
    let found: SyntaxNode | undefined;
    tree.iterate({
        from, to,
        enter(ref) {
            if (!found && matches(ref.node)) found = ref.node;
            return !found;
        },
    });
    return found;
}
