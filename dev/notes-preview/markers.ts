import {syntaxTree} from "@codemirror/language";
import { RangeSet, StateField } from "@codemirror/state";
import { EditorView, GutterMarker, gutter, ViewPlugin } from "@codemirror/view";
import { edits, hunks, inspectDraft, preview, type Edit } from "./incoming";

export class ChangeMarker extends GutterMarker {
    constructor(readonly group: Edit[], readonly base: string, readonly apply: (group: Edit[]) => void, readonly overlap: boolean) {
        super();
    }
    toDOM(view: EditorView) {
        queueMicrotask(()=>view.dom.querySelector(".cm-saved-changes")?.parentElement?.removeAttribute("aria-hidden"));
        const wrapper = document.createElement("span");
        wrapper.className = "saved-marker";
        const marker = document.createElement("button");
        marker.type = "button";
        marker.setAttribute("aria-label", "Review change here");
        marker.setAttribute("aria-expanded", "false");
        marker.textContent = "";
        const panel = document.createElement("span");
        panel.className = "marker-panel";
        panel.popover = "auto";
        const {before, after} = preview(this.base, this.group);
        for (const [sign, text] of [["−", before], ["+", after]]) {
            if (!text) continue;
            const row = document.createElement("code");
            row.textContent = sign + " " + text;
            panel.append(row);
        }
        if (this.overlap) panel.append("Your draft also changed here.");
        else {
            const button = document.createElement("button");
            button.textContent = "Apply to draft";
            button.onclick = () => this.apply(this.group);
            panel.append(button);
        }
        marker.onclick = () => {
            const rect = marker.getBoundingClientRect();
            Object.assign(panel.style,{position:"fixed",inset:"auto",left:Math.min(rect.right+6,innerWidth-240)+"px",top:Math.min(rect.top,innerHeight-130)+"px",margin:"0"});
            panel.togglePopover();
            marker.setAttribute("aria-expanded", String(panel.matches(":popover-open")));
        };
        wrapper.append(marker, panel);
        return wrapper;
    }
}

export function markers(base: string, saved: string, draft: string, apply: (group: Edit[])=>void) {
    const local = edits(base, draft);
    const ranges = [];
    for (const group of hunks(base, saved)) {
        const states = group.map(item=>inspectDraft(base,draft,item));
        if (states.every(state=>state.state === "applied")) continue;
        const at = group[0].from;
        let position = at;
        for (const edit of local) {
            if (edit.to <= at) position += edit.insert.length - (edit.to-edit.from);
            else if (edit.from < at) position -= at-edit.from;
        }
        const widget = new ChangeMarker(group,base,apply,states.some(state=>state.state==="overlap"));
        const start = position <= 0 ? 0 : draft.lastIndexOf("\n", Math.min(position, draft.length) - 1) + 1;
        ranges.push(widget.range(start));
    }
    const field = StateField.define<RangeSet<GutterMarker>>({
        create: () => RangeSet.of(ranges,true),
        update: (value,transaction) => {
            if (!transaction.docChanged) return value;
            const next = [];
            for (let cursor = value.iter(); cursor.value; cursor.next()) {
                const at = transaction.changes.mapPos(cursor.from, 1);
                next.push(cursor.value.range(transaction.newDoc.lineAt(at).from));
            }
            return RangeSet.of(next, true);
        }
    });
    return [field, gutter({class: "cm-saved-changes", markers: view => view.state.field(field)})];
}

function blockAt(view: EditorView, pos: number) {
    const doc = view.state.doc, line = doc.lineAt(pos);
    let node = syntaxTree(view.state).resolveInner(line.from + Math.min(1,line.length), -1);
    while (node.parent?.parent) node = node.parent;
    if (node.name === "Paragraph" || !node.parent || pos < node.from || pos > node.to) return {from:line.from,to:line.to};
    return {from:doc.lineAt(node.from).from,to:doc.lineAt(node.to).to};
}

export const addGutter = ViewPlugin.fromClass(class {
    button=document.createElement("button");
    hovered:number|null=null;
    follow=(event:PointerEvent)=>{
        if(event.buttons || event.pointerType==="touch" || event.target===this.button)return;
        const view=this.view,bounds=view.contentDOM.getBoundingClientRect();
        if(event.clientX<bounds.left-25 || event.clientX>bounds.right || event.clientY<bounds.top || event.clientY>bounds.bottom)return;
        const row=event.target instanceof Element?event.target.closest(".cm-line"):null;
        const pos=row&&view.contentDOM.contains(row)?view.posAtDOM(row,0):view.lineBlockAtHeight(event.clientY-view.documentTop).from;
        const from=blockAt(view,pos).from;
        if(from!==this.hovered){this.hovered=from;this.position()}
    };
    constructor(readonly view: EditorView) {
        this.button.type="button";
        this.button.className="insert-only";
        this.button.textContent="+";
        this.button.setAttribute("aria-label","Insert block");
        this.button.onmousedown=e=>e.preventDefault();
        this.button.onclick=()=>{
            if(view.state.readOnly)return;
            view.dom.dispatchEvent(new CustomEvent("insert-block-menu", {
                bubbles:true,detail:blockAt(view,this.hovered??view.state.selection.main.head).to
            }));
            view.focus();
        };
        view.dom.append(this.button);
        view.dom.addEventListener("pointermove",this.follow,{passive:true});
        this.position();
    }
    position(){
        const v=this.view;
        v.requestMeasure({key:this,read:()=>({
            line:v.coordsAtPos(blockAt(v,this.hovered??v.state.selection.main.head).from),
            editor:v.dom.getBoundingClientRect(),
            left:v.contentDOM.getBoundingClientRect().left
        }),write:({line,editor,left})=>{
            this.button.hidden=!line || v.state.readOnly;
            if(line){this.button.style.left=(left-editor.left-25)+"px";this.button.style.transform="translateY("+(line.top-editor.top)+"px)"}
        }});
    }
    update(u){if(u.selectionSet||u.docChanged)this.hovered=null;if(u.selectionSet||u.geometryChanged||u.viewportChanged||u.docChanged)this.position()}
    destroy(){this.view.dom.removeEventListener("pointermove",this.follow);this.button.remove()}
});
