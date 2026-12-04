import type {SyntaxNode} from "@lezer/common";
import {EditorView, keymap} from "@codemirror/view";
import {syntaxTree} from "@codemirror/language";

export function hasFormattingText(text:string) {
    return /\S/u.test(text);
}

export function emphasisEdit(text:string, from:number, to:number, mark:string) {
    const left = text.slice(0,from).match(/\*+$/)?.[0].length ?? 0;
    const right = text.slice(to).match(/^\*+/)?.[0].length ?? 0;
    const depth = Math.min(left,right);
    const remove = mark.length === 1 ? depth % 2 === 1 : depth >= 2;
    const value = text.slice(from,to);
    return {
        from:remove ? from-mark.length : from, to:remove ? to+mark.length : to,
        insert:remove ? value : mark+value+mark,
        anchor:from+(remove ? -mark.length : mark.length),
        head:to+(remove ? -mark.length : mark.length)
    };
}

export function formatSelection(view:EditorView, mark:string) {
    const range=view.state.selection.main;
    if(range.empty || view.state.readOnly) return false;
    if(!hasFormattingText(view.state.sliceDoc(range.from,range.to))) return true;
    for(let node:SyntaxNode|null=syntaxTree(view.state).resolveInner(range.from,1);node;node=node.parent) {
        if(["InlineCode","FencedCode","CodeBlock"].includes(node.name)) return true;
    }
    const edit=emphasisEdit(view.state.doc.toString(),range.from,range.to,mark);
    view.dispatch({changes:{from:edit.from,to:edit.to,insert:edit.insert},selection:{anchor:edit.anchor,head:edit.head},userEvent:"input.format"});
    return true;
}

export const emphasisKeys=keymap.of([
    {key:"Mod-b",run:view=>formatSelection(view,"**")},
    {key:"Mod-i",run:view=>formatSelection(view,"*")}
]);
