import {EditorSelection,Prec} from "@codemirror/state";
import {EditorView,keymap} from "@codemirror/view";
const verticalArrows=keymap.of(["ArrowUp","ArrowDown","Shift-ArrowUp","Shift-ArrowDown"].map(key=>({
    key,run(view){
        const {state}=view, caret=state.selection.main;
        const extend=key.startsWith("Shift-");
        if((!extend && !caret.empty) || state.selection.ranges.length!==1)return false;
        const direction=key.endsWith("ArrowUp")?-1:1;
        const line=state.doc.lineAt(caret.head);
        for (const table of Array.from(view.contentDOM.querySelectorAll<HTMLElement>(".notes-table[data-from]"))) {
            if(extend) break;
            const edge = Number(direction > 0 ? table.dataset.from : table.dataset.to);
            if (direction > 0 ? edge !== line.to + 1 : edge !== line.from - 1) continue;
            const rows = table.querySelectorAll("tr");
            const cell = rows[direction > 0 ? 0 : rows.length - 1]?.cells[0];
            if (!cell) continue;
            cell.dispatchEvent(new Event("edit-cell"));
            return true;
        }
        const box=view.coordsAtPos(caret.head,caret.assoc||1);
        if(!box)return false;
        const x=caret.goalColumn===undefined?box.left:view.contentDOM.getBoundingClientRect().left+caret.goalColumn;
        const height=parseFloat(getComputedStyle(view.contentDOM).lineHeight)||view.defaultLineHeight;
        const y=(box.top+box.bottom)/2+direction*height;
        const hit=document.caretRangeFromPoint(x,y);
        let target=hit&&view.contentDOM.contains(hit.startContainer)?view.posAtDOM(hit.startContainer,hit.startOffset):view.posAtCoords({x,y},false);
        const next=line.number+direction;
        const row=target==null?null:view.coordsAtPos(target);
        if(target==null || (target-caret.head)*direction<=0 || Math.abs(state.doc.lineAt(target).number-line.number)>1 ||
            (row && Math.abs(row.top-box.top)<2)){
            if(next<1 || next>state.doc.lines)target=direction<0?0:state.doc.length;
            else{
                const adjacent=state.doc.line(next);
                target=adjacent.from+Math.min(caret.head-line.from,adjacent.length);
            }
        }
        if (extend && next>=1 && next<=state.doc.lines && caret.head===line.from) {
            const adjacent=state.doc.line(next);
            const startBox=view.coordsAtPos(adjacent.from,1);
            const targetBox=view.coordsAtPos(target);
            if (state.doc.lineAt(target).number===next && startBox && targetBox &&
                startBox.top<targetBox.bottom && targetBox.top<startBox.bottom) target=adjacent.from;
        }
        const goal=x-view.contentDOM.getBoundingClientRect().left;
        const range=extend ? EditorSelection.range(caret.anchor,target,goal) : EditorSelection.cursor(target,0,undefined,goal);
        view.dispatch({selection:EditorSelection.create([range]),
            effects:EditorView.scrollIntoView(target,{y:"nearest"}),userEvent:"select"});
        return true;
    }
})));
const graphemes=new Intl.Segmenter(undefined,{granularity:"grapheme"});
const characterArrows = keymap.of(["ArrowLeft", "ArrowRight", "Shift-ArrowLeft", "Shift-ArrowRight"].map(key => ({
    key, run(view) {
        const {doc, selection} = view.state;
        const right = key.endsWith("Right");
        const extend = key.startsWith("Shift-");
        const ranges = selection.ranges.map(range => {
            if (!extend && !range.empty) return EditorSelection.cursor(right ? range.to : range.from);
            const line = doc.lineAt(range.head);
            const segment = graphemes.segment(line.text).containing(range.head-line.from-(right ? 0 : 1));
            const next = segment
                ? line.from+segment.index+(right ? segment.segment.length : 0)
                : Math.max(0, Math.min(doc.length, range.head+(right ? 1 : -1)));
            return extend ? EditorSelection.range(range.anchor, next) : EditorSelection.cursor(next);
        });
        view.dispatch({selection:EditorSelection.create(ranges,selection.mainIndex),scrollIntoView:true,userEvent:"select"});
        return true;
    }
})));
const commandLineBoundary = keymap.of(["Left", "Right"].map(direction => ({
    key: "Meta-Arrow" + direction,
    run(view) {
        const caret = view.state.selection.main;
        const line = view.state.doc.lineAt(caret.head);
        const forward = direction === "Right";
        const edge = forward ? line.to : line.from;
        const edgeBox = view.coordsAtPos(edge, forward ? -1 : 1);
        const caretBox = view.coordsAtPos(caret.head);
        const sameRow = edgeBox && caretBox && edgeBox.top < caretBox.bottom && caretBox.top < edgeBox.bottom;
        const boundary = sameRow ? edge : view.moveToLineBoundary(caret, forward, true).head;
        const head = forward
            ? Math.max(caret.head, Math.min(line.to, boundary))
            : Math.min(caret.head, Math.max(line.from, boundary));
        view.dispatch({selection: {anchor: head}, effects: EditorView.scrollIntoView(head, {y: "nearest"}), userEvent: "select"});
        return true;
    },
})));

const words=new Intl.Segmenter(undefined,{granularity:"word"});
const extendWord=keymap.of(["Left","Right"].map(direction=>({
    key:"Shift-Alt-Arrow"+direction,
    run(view){
        const {state}=view;
        const forward=direction==="Right";
        const ranges=state.selection.ranges.map(range=>{
            const line=state.doc.lineAt(range.head);
            const offset=range.head-line.from;
            const segments=words.segment(line.text);
            let head=offset;
            while(forward?head<line.length:head>0){
                const segment=segments.containing(forward?head:head-1);
                if(!segment)break;
                head=forward?segment.index+segment.segment.length:segment.index;
                if(segment.isWordLike)break;
            }
            const target=head!==offset?line.from+head:Math.max(0,Math.min(state.doc.length,range.head+(forward?1:-1)));
            return EditorSelection.range(range.anchor,target);
        });
        view.dispatch({selection:EditorSelection.create(ranges,state.selection.mainIndex),scrollIntoView:true,userEvent:"select"});
        return true;
    }
})));

const removeTableSpacer = keymap.of([{key:"Backspace",run(view){
    const {doc, selection} = view.state;
    if (selection.ranges.length !== 1 || !selection.main.empty) return false;
    const line = doc.lineAt(selection.main.head);
    if (line.length || line.number === doc.lines || line.number === 1) return false;
    const table = view.contentDOM.querySelector(`.notes-table[data-to="${line.from-1}"]`);
    if (!table) return false;
    view.dispatch({changes:{from:line.from,to:line.from+1},selection:{anchor:line.from},userEvent:"delete.backward"});
    return true;
}}]);
export const navigation=[Prec.highest(removeTableSpacer),Prec.highest(extendWord),Prec.highest(characterArrows),Prec.highest(commandLineBoundary),Prec.highest(verticalArrows)];
