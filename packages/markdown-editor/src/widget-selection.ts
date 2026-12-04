import type {EditorView} from "@codemirror/view";

// Rendered titles may be generated, so map only text found in the source.
export function selectWidgetWord(root:HTMLElement, view:EditorView, start:number, source:string, event:MouseEvent) {
    const hit=document.caretRangeFromPoint(event.clientX,event.clientY);
    if (!hit || !root.contains(hit.startContainer)) return false;
    const walker=document.createTreeWalker(root,NodeFilter.SHOW_TEXT);
    let offset=0;
    while(walker.nextNode()) {
        const node=walker.currentNode;
        const value=node.textContent ?? "";
        if(!value.trim()) continue;
        const at=source.indexOf(value,offset);
        if(at<0) continue;
        if(node===hit.startContainer) {
            const word=view.state.wordAt(start+at+hit.startOffset);
            if(!word) return false;
            event.preventDefault();
            view.dispatch({selection:word,userEvent:"select.pointer"});
            view.focus();
            return true;
        }
        offset=at+value.length;
    }
    return false;
}
