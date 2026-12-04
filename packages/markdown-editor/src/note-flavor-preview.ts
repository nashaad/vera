import {selectWidgetWord} from "./widget-selection";
import {imageResolver,renderNote} from './note-render';
import {keptSource,previewStale} from './keep-source';
import {Decoration,EditorView,WidgetType} from "@codemirror/view";
import {StateField,type EditorState,type Range} from "@codemirror/state";
import type {SyntaxNode} from "@lezer/common";
import {syntaxTree} from "@codemirror/language";

class CalloutLabel extends WidgetType {
    constructor(readonly label:string){super()}
    override eq(other:CalloutLabel){return other.label===this.label}
    toDOM(){const label=document.createElement("strong");label.textContent=this.label;return label}
    override ignoreEvent(){return false}
}

class FoldableCallout extends WidgetType {
    constructor(readonly source:string,readonly start:number){super()}
    override eq(other:FoldableCallout){return other.source===this.source&&other.start===this.start}
    toDOM(view:EditorView){
        const wrapper=document.createElement("div");
        wrapper.className="reading";
        wrapper.innerHTML=renderNote(this.source,view.state.facet(imageResolver));
        wrapper.ondblclick=e=>{
            if((e.target as Element).closest("summary,a"))return;
            selectWidgetWord(wrapper,view,this.start,this.source,e);
        };
        return wrapper;
    }
}

export function headings(text:string){
    let fence="";
    const entries=[];
    let pos=0;
    for(const line of text.split("\n")){
        const delimiter=line.match(/^ {0,3}(`{3,}|~{3,})/);
        if(delimiter){if(!fence)fence=delimiter[1]??"";else if((delimiter[1]??"").startsWith(fence))fence="";}
        else if(!fence){
            const heading=line.match(/^ {0,3}#{1,6}\s+(.+?)\s*#*$/);
            if(heading)entries.push({name:(heading[1]??"").trim(),pos});
        }
        pos+=line.length+1;
    }
    return entries;
}
function build(state:EditorState){
    const marks:Range<Decoration>[]=[],tree=syntaxTree(state),caret=state.selection.main;
    let warning=false,callout="";
    for(let n=1;n<=state.doc.lines;n++){
        const line=state.doc.line(n);
        const active=caret.from<=line.to&&caret.to>=line.from||keptSource(state,line.from,line.to);
        function code(at:number){for(let node:SyntaxNode|null=tree.resolveInner(at,1);node;node=node.parent)if(["FencedCode","CodeBlock","InlineCode"].includes(node.name))return true;return false}
        const title=line.text.match(/^>\s*\[!(\w[\w-]*)\]/);
        if(title && /^[+-]/.test(line.text.slice(title[0].length)) && !code(line.from)){
            let last=n;
            while(last<state.doc.lines && /^>/.test(state.doc.line(last+1).text))last++;
            const end=state.doc.line(last).to;
            if((caret.to<line.from || caret.from>end)&&!keptSource(state,line.from,end)){
                marks.push(Decoration.replace({block:true,widget:new FoldableCallout(state.doc.sliceString(line.from,end),line.from)}).range(line.from,end));
                n=last;callout="";continue;
            }
        }
        if(title)callout=/^col(?:-md)?$/i.test(title[1]??"")?"":(title[1]??"").toLowerCase();
        else if(!line.text.startsWith(">"))callout="";
        if(callout && !code(line.from)){
            if(title && !active){
                const end=line.from+title[0].length;
                const custom=line.text.slice(title[0].length).trim();
                const widget=custom?undefined:new CalloutLabel(callout.charAt(0).toUpperCase()+callout.slice(1));
                marks.push(Decoration.replace({widget}).range(line.from,end));
            }
            marks.push(Decoration.line({class:title?"obs-callout-title":"obs-callout-body",attributes:{"data-kind":callout}}).range(line.from));
        }
        if(code(line.from))continue;
        if(/^::: warning\s*$/.test(line.text)){warning=true;marks.push(Decoration.line({class:"note-warning-title"}).range(line.from));if(!active)marks.push(Decoration.replace({}).range(line.from,line.from+4));continue}
        if(warning){const closing=/^:::\s*$/.test(line.text);marks.push(Decoration.line({class:closing&&!active?"note-warning-end":"note-warning-body"}).range(line.from));if(closing){warning=false;if(!active)marks.push(Decoration.replace({}).range(line.from,line.to));continue}}
        for(const match of line.text.matchAll(/==([^=\s](?:.*?[^=\s])?)==|\[\[#([^\]|]+)(?:\|([^\]]+))?\]\]/g)){
            const start=line.from+match.index,end=start+match[0].length;
            if(code(start)||line.text[match.index-1]==="\\")continue;
            const heading=match[2]??"",link=!!heading,prefix=link?(match[3]?match[0].indexOf("|")+1:3):2;
            marks.push(Decoration.mark(link?{tagName:"a",attributes:{href:"#"+encodeURIComponent(heading),"data-note-heading":heading}}:{class:"note-highlight"}).range(start+prefix,end-2));
            if(!active)marks.push(Decoration.replace({}).range(start,start+prefix),Decoration.replace({}).range(end-2,end));
        }
    }
    return Decoration.set(marks,true);
}
export const notePreview=StateField.define({create:build,update:(v,t)=>previewStale(t)?build(t.state):v,provide:f=>EditorView.decorations.from(f)});
