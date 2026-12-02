import {selectWidgetWord} from "./widget-selection";
import {syntaxTree} from '@codemirror/language';
import {StateField,RangeSetBuilder} from '@codemirror/state';
import {Decoration,WidgetType,EditorView} from '@codemirror/view';
import {renderNote} from './note-render';
class Columns extends WidgetType{
 constructor(readonly source:string,readonly start:number){super()}
 toDOM(view){const d=document.createElement('div');d.className='reading';d.innerHTML=renderNote(this.source);for(const [index,img] of Array.from(d.querySelectorAll('img')).entries()){
 const match=Array.from(this.source.matchAll(/!\[([^\]\n]*)\]\([^)]+\)/g))[index];if(!match)continue;
 const tokens=match[1].split('|');const size=tokens.find(t=>/^\d+$/.test(t));if(size)img.style.width=size+'px';
 const frame=document.createElement('span');frame.className='column-image';img.replaceWith(frame);frame.append(img);
 const grip=document.createElement('button');grip.className='column-grip';grip.ariaLabel='Resize image';frame.append(grip);
 grip.onmousedown=e=>{e.preventDefault();e.stopPropagation();const x=e.clientX,w=img.getBoundingClientRect().width,max=img.closest('.notes-column').clientWidth-26;let width=w;
 const move=ev=>{width=Math.max(32,Math.min(max,Math.round(w+ev.clientX-x)));img.style.width=width+'px'};
 const up=()=>{window.removeEventListener('mousemove',move);window.removeEventListener('mouseup',up);if(width===w)return;const from=this.start+match.index+2;view.dispatch({changes:{from,to:from+match[1].length,insert:[...tokens.filter(t=>!/^\d+$/.test(t)),width].join('|')}})};
 window.addEventListener('mousemove',move);window.addEventListener('mouseup',up)};
 }
 d.style.userSelect="text";
 d.setAttribute("contenteditable","false");
 for(const cell of d.querySelectorAll(".notes-column")){
    cell.setAttribute("contenteditable","true");
    cell.setAttribute("aria-readonly","true");
    cell.addEventListener("beforeinput",event=>event.preventDefault());
    cell.addEventListener("mousedown",event=>event.stopPropagation());
 }

 let activate: ReturnType<typeof setTimeout>;
 d.ondblclick=e=>{
    clearTimeout(activate);
    if(!e.target.closest('a,button')) selectWidgetWord(d,view,this.start,this.source,e);
 };
 d.onclick=e=>{if(e.target.closest('a,button')||!window.getSelection()?.isCollapsed)return;
 if(e.detail>1)return;
 activate=setTimeout(()=>{if(d.isConnected && window.getSelection()?.isCollapsed){view.dispatch({selection:{anchor:this.start}});view.focus()}},350)
 };return d}
}
function build(s){const b=new RangeSetBuilder();syntaxTree(s).iterate({enter:n=>{if(n.name!=='Blockquote'||!/^>\s*\[!col\]\s*$/i.test(s.doc.lineAt(n.from).text))return;if(!s.selection.ranges.some(r=>r.from<=n.to&&r.to>=n.from))b.add(n.from,n.to,Decoration.replace({block:true,widget:new Columns(s.sliceDoc(n.from,n.to),n.from)}));else {for(let i=s.doc.lineAt(n.from).number;i<=s.doc.lineAt(n.to).number;i++){const at=s.doc.line(i).from;b.add(at,at,Decoration.line({attributes:{class:'notes-column-source'}}))}}return false}});return b.finish()}
export const colEditor=StateField.define({create:build,update:(old,tr)=>tr.docChanged||tr.selection?build(tr.state):old,provide:f=>EditorView.decorations.from(f)});
