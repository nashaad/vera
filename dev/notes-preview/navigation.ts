import {EditorSelection,Prec} from "@codemirror/state";
import {EditorView,keymap} from "@codemirror/view";
const verticalArrows=keymap.of(["ArrowUp","ArrowDown"].map(key=>({
    key,run(view){
        const {state}=view, caret=state.selection.main;
        if(!caret.empty || state.selection.ranges.length!==1)return false;
        const direction=key==="ArrowUp"?-1:1;
        const line=state.doc.lineAt(caret.head);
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
        view.dispatch({selection:EditorSelection.create([EditorSelection.cursor(target,0,undefined,x-view.contentDOM.getBoundingClientRect().left)]),
            effects:EditorView.scrollIntoView(target,{y:"nearest"}),userEvent:"select"});
        return true;
    }
})));
const graphemes=new Intl.Segmenter(undefined,{granularity:"grapheme"});
const characterArrows=keymap.of(["ArrowLeft","ArrowRight"].map(key=>({
    key,run(view){
        const {state}=view;
        const right=key==="ArrowRight";
        const selection=state.selection;
        const ranges=selection.ranges.map(range=>{
            if(!range.empty)return EditorSelection.cursor(right?range.to:range.from);
            const pos=range.head,line=state.doc.lineAt(pos);
            if(right && pos===line.to)return EditorSelection.cursor(Math.min(state.doc.length,pos+1));
            if(!right && pos===line.from)return EditorSelection.cursor(Math.max(0,pos-1));
            const part=graphemes.segment(line.text).containing(pos-line.from-(right?0:1));
            return EditorSelection.cursor(part?line.from+part.index+(right?part.segment.length:0):pos);
        });
        view.dispatch({selection:EditorSelection.create(ranges,selection.mainIndex),scrollIntoView:true,userEvent:"select"});
        return true;
    }
})));
const commandLineEnd=keymap.of([{key:"Meta-ArrowRight",run(view){
    const caret=view.state.selection.main;
    const line=view.state.doc.lineAt(caret.head);
    const boundary=view.moveToLineBoundary(caret,true,true);
    const head=Math.max(caret.head,Math.min(line.to,boundary.head));
    view.dispatch({selection:{anchor:head},effects:EditorView.scrollIntoView(head,{y:"nearest"}),userEvent:"select"});
    return true;
}}]);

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

export const navigation=[Prec.highest(extendWord),Prec.highest(characterArrows),Prec.highest(commandLineEnd),Prec.highest(verticalArrows)];
