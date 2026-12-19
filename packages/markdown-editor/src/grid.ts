import {closeCellEditorOnReadOnly,editTableCell} from "./table-cell-editor";
import {tablePreviewEnd} from "./table-range";
import {imageResolver,renderNoteFragment} from './note-render';
import {keptSource,previewStale} from './keep-source';
import type {GutterMarker} from '@codemirror/view';
export interface TableCellMarker {
    at: number;
    marker: GutterMarker;
}
export const tableReview = Facet.define<(state: EditorState) => TableCellMarker[]>();
import {syntaxTree} from '@codemirror/language';
import type {SyntaxNode} from '@lezer/common';
import {Facet, StateField, RangeSetBuilder, type EditorState} from '@codemirror/state';
import {Decoration,WidgetType,EditorView} from '@codemirror/view';
class Grid extends WidgetType {
    constructor(readonly from:number,readonly source:string,readonly rows:{text:string,pos:number,markers:GutterMarker[]}[][]){super()}
    toDOM(view:EditorView){
        const wrap=document.createElement('div');
        wrap.className='notes-table';
        wrap.dataset.from=String(this.from);
        wrap.dataset.to=String(this.from+this.source.length);
        wrap.append(renderNoteFragment(this.source,view.state.facet(imageResolver)));
        const table=wrap.querySelector('table');
        if(!table)return wrap;
        Array.from(table.rows).forEach((row,rowIndex)=>{
            Array.from(row.cells).forEach((cell,cellIndex)=>{
                const item=this.rows[rowIndex]?.[cellIndex];
                if(!item)return;
                for(const marker of item.markers){
                    const dot=marker.toDOM!(view) as HTMLElement;
                    dot.classList.add('cell-marker');
                    cell.append(dot);
                }
                const edit=()=>editTableCell(view,cell,item.pos,item.text);
                cell.addEventListener('edit-cell',edit);
                cell.onmousedown=event=>{
                    if((event.target as Element).closest('a,.cell-marker'))return;
                    event.preventDefault();
                    edit();
                };
            });
        });
        return wrap;
    }
}
function grids(state:EditorState){const ranges=new RangeSetBuilder<Decoration>();
 const pending=state.facet(tableReview).flatMap(markers=>markers(state));
syntaxTree(state).iterate({enter(n){if(n.name!=='Table')return;
 const end=tablePreviewEnd(state,n.node);
 if(state.selection.ranges.some(r=>r.from<=end&&r.to>=n.from)||keptSource(state,n.from,end))return false;
 const rows:Grid['rows']=[];for(let row:SyntaxNode|null=n.node.firstChild;row&&row.to<=end;row=row.nextSibling){if(!['TableHeader','TableRow'].includes(row.name))continue;
 const raw=state.sliceDoc(row.from,row.to);const at=row.from;const cells:Grid['rows'][number]=[];let start=raw.startsWith('|')?1:0;
 function cell(end:number){const v=raw.slice(start,end);cells.push({markers:pending.filter(entry=>entry.at>=at+start&&entry.at<=at+end).map(entry=>entry.marker),text:v.trim(),pos:at+start+(v.search(/\S/) < 0?0:v.search(/\S/))})}
 for(let k=start;k<raw.length;k++){if(raw[k]==='\\'){k++;continue}if(raw[k]==='|'){cell(k);start=k+1}}
 if(start<raw.length&&raw.slice(start).trim()||!raw.trimEnd().endsWith('|'))cell(raw.length);
 rows.push(cells)}if(rows.length)ranges.add(n.from,end,Decoration.replace({block:true,widget:new Grid(n.from,state.sliceDoc(n.from,end),rows)}));return false}});return ranges.finish()}
const gridField=StateField.define({create:grids,update:(old,tr)=>previewStale(tr)?grids(tr.state):old,provide:f=>EditorView.decorations.from(f)});
export const tableGrid=[gridField,closeCellEditorOnReadOnly];
