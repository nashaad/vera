import {EditorView} from "@codemirror/view";

// The DOM lib in use types HighlightRegistry without its Map methods.
function highlights(){return CSS.highlights as unknown as Map<string,Highlight>}

const firstClick = new WeakMap<EditorView, {pos:number, doc:EditorView["state"]["doc"]}>();

// Keep the rendered layout stable until a mouse gesture commits its selection.
export const mouseSelection = EditorView.domEventHandlers({
    mousedown(event,view) {
        const target=event.target;
        if(event.button!==0 || event.detail>2 || event.shiftKey || event.altKey || event.metaKey || event.ctrlKey ||
            !(target instanceof Element) || !target.closest(".cm-line") ||
            target.closest("button,input,select,[contenteditable=false]") || !CSS.highlights) return false;
        function pointerPos(x:number,y:number,element:Element|null){
            const row=element?.closest(".cm-line");
            const measured=view.posAtCoords({x,y},false);
            if(!row || !view.contentDOM.contains(row))return measured;
            const line=view.state.doc.lineAt(view.posAtDOM(row,0));
            const hit=document.caretRangeFromPoint(x,y);
            if(hit?.startContainer.nodeType===Node.TEXT_NODE && row.contains(hit.startContainer)) {
                return view.posAtDOM(hit.startContainer,hit.startOffset);
            }
            if(measured!==null && measured>=line.from && measured<=line.to)return measured;
            return line.from;
        }
        const anchor=pointerPos(event.clientX,event.clientY,target);
        if(anchor===null)return false;
        if (event.detail === 2) {
            const first = firstClick.get(view);
            const pos = first?.doc === view.state.doc ? first.pos : anchor;
            const word = view.state.wordAt(pos);
            if (!word) return false;
            event.preventDefault();
            view.dispatch({selection: word, userEvent:"select.pointer"});
            view.focus();
            return true;
        }
        firstClick.set(view,{pos:anchor,doc:view.state.doc});
        event.preventDefault();
        let head=anchor, dragging=false;
        const doc=view.state.doc;
        const move=(e:MouseEvent)=>{
            if(!dragging && Math.hypot(e.clientX-event.clientX,e.clientY-event.clientY)<3)return;
            dragging=true;
            head=pointerPos(e.clientX,e.clientY,document.elementFromPoint(e.clientX,e.clientY))??head;
            if(doc!==view.state.doc)return;
            const start=view.domAtPos(Math.min(anchor,head)),end=view.domAtPos(Math.max(anchor,head));
            const range=document.createRange();
            range.setStart(start.node,start.offset);
            range.setEnd(end.node,end.offset);
            highlights().set("notes-drag",new Highlight(range));
        };
        const cleanup=()=>{
            window.removeEventListener("mousemove",move,true);
            window.removeEventListener("mouseup",up,true);
            window.removeEventListener("blur",cleanup);
            highlights().delete("notes-drag");
        };
        const up=(e:MouseEvent)=>{
            if(dragging)move(e);
            cleanup();
            if(doc!==view.state.doc || !view.dom.isConnected)return;
            view.focus();
            view.dispatch({selection:{anchor,head},userEvent:"select.pointer"});
        };
        window.addEventListener("mousemove",move,true);
        window.addEventListener("mouseup",up,true);
        window.addEventListener("blur",cleanup);
        return true;
    }
});
