import chart from "./reef-chart.png";
import {renderNote as render} from "./render.js";
const chartPath="reef-chart.png";
export function imageURL(ref:string){return ref===chartPath?chart:ref}
export function renderNote(text:string){
    const html=render(text);
    const template=document.createElement("template");
    template.innerHTML=html;
    for(const warning of template.content.querySelectorAll(".warning")){
        const title=document.createElement("strong");
        title.className="warning-label";
        title.textContent="Warning";
        warning.prepend(title);
    }
    for(const quote of template.content.querySelectorAll("blockquote")){
        const first=quote.firstElementChild;
        if(first?.tagName!=="P")continue;
        const node=first.firstChild;
        if(node?.nodeType!==Node.TEXT_NODE)continue;
        const match=node.textContent.match(/^\[!(\w[\w-]*)\]([+-]?)([^\n]*)(?:\n|$)/);
        if(!match)continue;
        const kind=match[1].toLowerCase();
        quote.classList.add("note-callout");
        quote.dataset.kind=kind;
        const label=document.createElement("strong");
        label.className="warning-label";
        label.textContent=match[3].trim()||kind[0].toUpperCase()+kind.slice(1);
        node.textContent=node.textContent.slice(match[0].length);
        if(!first.textContent.trim()&&!first.children.length)first.remove();
        if(match[2]){
            const details=document.createElement("details");
            details.className="note-callout";
            details.dataset.kind=kind;
            details.open=match[2]==="+";
            const summary=document.createElement("summary");
            summary.append(label);
            details.append(summary,...quote.childNodes);
            quote.replaceWith(details);
        }else quote.prepend(label);
    }
    const walker=document.createTreeWalker(template.content,NodeFilter.SHOW_TEXT);
    const nodes=[];
    while(walker.nextNode())nodes.push(walker.currentNode);
    for(const node of nodes){
        if(node.parentElement?.closest("code,pre,a"))continue;
        const parts=node.textContent.split(/(\[\[#.*?\]\])/g);
        if(parts.length===1)continue;
        node.replaceWith(...parts.map((part,index)=>{
            if(index%2===0)return part;
            const [name,label]=part.slice(3,-2).split("|");
            const a=document.createElement("a");a.dataset.noteHeading=name;a.href="#"+encodeURIComponent(name);a.textContent=label||name;return a;
        }));
    }

    return template.innerHTML.replaceAll('src="reef-chart.png"', 'src="'+chart+'"');
}
