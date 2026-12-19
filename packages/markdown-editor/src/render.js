import MarkdownIt from 'markdown-it';
import {full as emoji} from 'markdown-it-emoji';
import sub from 'markdown-it-sub';
import sup from 'markdown-it-sup';
import ins from 'markdown-it-ins';
import mark from 'markdown-it-mark';
import footnote from 'markdown-it-footnote';
import defs from 'markdown-it-deflist';
import abbr from 'markdown-it-abbr';
import container from 'markdown-it-container';
import {parseWikiTarget} from './wiki-target';
import hljs from 'highlight.js/lib/common';
import DOMPurify from 'dompurify';
const md=new MarkdownIt({html:false,breaks:true,linkify:true,typographer:true,highlight:(text,lang)=>hljs.getLanguage(lang)?hljs.highlight(text,{language:lang}).value:''});
for(const plugin of [emoji,sub,sup,ins,mark,footnote,defs,abbr])md.use(plugin);
md.use(container,'warning');
md.inline.ruler.before('image','wiki_image',(state,silent)=>{
 const match=/^!\[\[([^|\]\n]+?\.(?:png|jpe?g|gif|webp))(?:\|(\d+))?\]\]/i.exec(state.src.slice(state.pos));
 if(!match || !md.validateLink(match[1]))return false;
 if(!silent){
    const token=state.push("image","img",0);
    token.attrSet("src",match[1]);token.attrSet("alt",match[1]);token.content=match[1];token.children=[];
    if(match[2])token.attrSet("width",match[2]);
 }
 state.pos+=match[0].length;return true;
});
md.inline.ruler.before('link','wiki',(state,silent)=>{
 const m=/^\[\[([^\[\]#|\n]+(?:#[^\[\]|\n]*)?)(?:\|([^\]\n]+))?\]\]/.exec(state.src.slice(state.pos));if(!m)return false;
 const target=parseWikiTarget(m[1]);if(!target)return false;
 if(!silent){const t=state.push('link_open','a',1);t.attrSet('href','/follow?title='+encodeURIComponent(m[1]));const body=state.push('text','',0);body.content=m[2]||(target.blockId?target.title:m[1]);state.push('link_close','a',-1)}state.pos+=m[0].length;return true;
});
// DOMPurify imported before a window exists is an unbound factory without sanitize.
let purify,purifyWindow;
function sanitizer(){
 if(purifyWindow!==window){purify=DOMPurify.isSupported?DOMPurify:DOMPurify(window);purifyWindow=window}
 return purify;
}
export const renderNote=text=>sanitizer().sanitize(md.render(text));
export const renderNoteFragment=text=>sanitizer().sanitize(md.render(text),{RETURN_DOM_FRAGMENT:true});
const renderQuote=md.renderer.rules.blockquote_open;
md.core.ruler.after('inline','columns',state=>{
 const ts=state.tokens;
 for(let i=0;i<ts.length;i++){
  if(ts[i].type!=='blockquote_open'||ts[i+1]?.type!=='paragraph_open')continue;
  const inline=ts[i+2];if(inline?.type!=='inline')continue;
  const m=/^\[!(col|col-md)\](?:\n|$)/i.exec(inline.content);if(!m)continue;
  ts[i].attrSet('class',m[1]==='col'?'notes-columns':'notes-column');
  inline.content=inline.content.slice(m[0].length);inline.children=[];state.md.inline.parse(inline.content,state.md,state.env,inline.children);
  if(!inline.content){ts[i+1].hidden=true;ts[i+3].hidden=true}
 }
});
const imageRule=md.renderer.rules.image;
md.renderer.rules.image=(ts,i,opts,env,self)=>{const t=ts[i];const size=t.content.split('|').find(x=>/^\d+$/.test(x));if(size)t.attrSet('width',size);return imageRule(ts,i,opts,env,self)};
