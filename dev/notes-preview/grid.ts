import {editTableCell} from "./table-cell-editor";
import {tablePreviewEnd} from "./table-range";
import {renderNote} from './note-render';
import {ChangeMarker} from './markers';
import {hunks, inspectDraft} from './incoming';
export const tableReview = Facet.define();
import {syntaxTree} from '@codemirror/language';
import {Facet, StateField, RangeSetBuilder} from '@codemirror/state';
import {Decoration,WidgetType,EditorView} from '@codemirror/view';
class Grid extends WidgetType {
 constructor(readonly from:number,readonly source:string,readonly rows:{text:string,pos:number}[][]){super()}
 toDOM(view:EditorView){
  const wrap=document.createElement('div');wrap.className='notes-table';wrap.dataset.from=String(this.from);wrap.dataset.to=String(this.from+this.source.length);wrap.innerHTML=renderNote(this.source);
  const table=wrap.querySelector('table');
  if(!table)return wrap;
  Array.from(table.rows).forEach((row,i)=>Array.from(row.cells).forEach((cell,j)=>{
    const item=this.rows[i]?.[j];if(!item)return;
    for(const marker of item.markers){const dot=marker.toDOM(view);dot.classList.add('cell-marker');cell.append(dot)}
    cell.addEventListener("edit-cell",()=>editTableCell(view,cell,item.pos,item.text));
    cell.onmousedown=e=>{if(e.target.closest('a,.cell-marker'))return;e.preventDefault();editTableCell(view,cell,item.pos,item.text)};
  }));
  return wrap
 }
}
function grids(state){const ranges=new RangeSetBuilder();
 const context=state.facet(tableReview)[0],pending=[];
 if(context){
    const draft=state.doc.toString();
    for(const group of hunks(context.base,context.saved)){
        const states=group.map(edit=>inspectDraft(context.base,draft,edit));
        const change=states.find(result=>result.state==="ready");
        if(change)pending.push({at:change.from,marker:new ChangeMarker(group,context.base,context.apply,states.some(result=>result.state==="overlap"))});
    }
 }
syntaxTree(state).iterate({enter(n){if(n.name!=='Table')return;
 const end=tablePreviewEnd(state,n.node);
 if(state.selection.ranges.some(r=>r.from<=end&&r.to>=n.from))return false;
 const rows=[];for(let row=n.node.firstChild;row&&row.to<=end;row=row.nextSibling){if(!['TableHeader','TableRow'].includes(row.name))continue;
 const raw=state.sliceDoc(row.from,row.to);const cells=[];let start=raw.startsWith('|')?1:0;
 function cell(end){const v=raw.slice(start,end);cells.push({markers:pending.filter(entry=>entry.at>=row.from+start&&entry.at<=row.from+end).map(entry=>entry.marker),text:v.trim(),pos:row.from+start+(v.search(/\S/) < 0?0:v.search(/\S/))})}
 for(let k=start;k<raw.length;k++){if(raw[k]==='\\'){k++;continue}if(raw[k]==='|'){cell(k);start=k+1}}
 if(start<raw.length&&raw.slice(start).trim()||!raw.trimEnd().endsWith('|'))cell(raw.length);
 rows.push(cells)}if(rows.length)ranges.add(n.from,end,Decoration.replace({block:true,widget:new Grid(n.from,state.sliceDoc(n.from,end),rows)}));return false}});return ranges.finish()}
export const tableGrid=StateField.define({create:grids,update:(old,tr)=>tr.docChanged||tr.selection||tr.reconfigured?grids(tr.state):old,provide:f=>EditorView.decorations.from(f)});
