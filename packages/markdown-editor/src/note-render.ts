import {Facet} from "@codemirror/state";
import {renderNoteFragment as render} from "./render.js";
export const imageResolver=Facet.define<(ref:string)=>string,(ref:string)=>string>({combine:values=>values[0]??(ref=>ref)});
export function renderNoteFragment(text:string,resolve:(ref:string)=>string=ref=>ref):DocumentFragment{
    const fragment=render(text);
    for(const warning of Array.from(fragment.querySelectorAll(".warning"))){
        const title=document.createElement("strong");
        title.className="warning-label";
        title.textContent="Warning";
        warning.prepend(title);
    }
    for(const quote of Array.from(fragment.querySelectorAll("blockquote"))){
        const first=quote.firstElementChild;
        if(first?.tagName!=="P")continue;
        const node=first.firstChild;
        if(node?.nodeType!==Node.TEXT_NODE)continue;
        const match=(node.textContent??"").match(/^\[!(\w[\w-]*)\]([+-]?)([^\n]*)(?:\n|$)/);
        if(!match)continue;
        const kind=(match[1]??"").toLowerCase();
        quote.classList.add("note-callout");
        quote.dataset.kind=kind;
        const label=document.createElement("strong");
        label.className="warning-label";
        label.textContent=(match[3]??"").trim()||kind.charAt(0).toUpperCase()+kind.slice(1);
        node.textContent=(node.textContent??"").slice(match[0].length);
        if(!(first.textContent??"").trim()&&!first.children.length)first.remove();
        if(match[2]){
            const details=document.createElement("details");
            details.className="note-callout";
            details.dataset.kind=kind;
            details.open=match[2]==="+";
            const summary=document.createElement("summary");
            summary.append(label);
            details.append(summary,...Array.from(quote.childNodes));
            quote.replaceWith(details);
        }else quote.prepend(label);
    }
    const walker=document.createTreeWalker(fragment,NodeFilter.SHOW_TEXT);
    const nodes:Text[]=[];
    while(walker.nextNode())nodes.push(walker.currentNode as Text);
    for(const node of nodes){
        if(node.parentElement?.closest("code,pre,a"))continue;
        const parts=(node.textContent??"").split(/(\[\[#.*?\]\])/g);
        if(parts.length===1)continue;
        node.replaceWith(...parts.map((part,index)=>{
            if(index%2===0)return part;
            const [name="",label]=part.slice(3,-2).split("|");
            const a=document.createElement("a");a.dataset.noteHeading=name;a.href="#"+encodeURIComponent(name);a.textContent=label||name;return a;
        }));
    }

    for(const img of Array.from(fragment.querySelectorAll("img[src]")))img.setAttribute("src",resolve(img.getAttribute("src")??""));
    return fragment;
}
export function renderNote(text:string,resolve:(ref:string)=>string=ref=>ref){
    const container=document.createElement("div");
    container.append(renderNoteFragment(text,resolve));
    return container.innerHTML;
}
