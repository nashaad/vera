import {followDesktopTheme,inDesktopNotesPane} from "./desktop-theme";
import {colEditor,emphasisKeys,escapeWikiTitle,formatSelection,hasFormattingText,headings,ImageRefusal,imageResolver,mouseSelection,navigation,notePreview,notesFlavor,parseLinkTarget,prepareImage,renderNote,tableGrid,tableReview,wikiExists,type DroppedFile} from "@corvines/markdown-editor";
import {MarkdownEditor, type MarkdownEditorHandle} from "@corvines/markdown-editor/react";
import {Compartment,Prec} from '@codemirror/state';
import {applyTheme} from "../../clients/ui/src/theme/apply";
import {BUILTIN_THEME_REGISTRY} from "../../clients/ui/src/theme/registry";
import {markers,addGutter} from './markers';
import {adoptsIncoming, applyIncoming, historyBoundary, hunks, incomingTransaction, inspectDraft, preview, rebaseDraft, type Edit} from './incoming';
import {checkReveal,NOTE_LINK_CHANNEL,NOTE_SHORTCUT_CHANNEL,NotesApi,NotesApiError,type NoteReveal} from '../../extensions/notes/browser/api';
import {TagsPanel} from './tags';
import {ModeSwitch} from './mode-switch';
import {isSaveChord} from './save-shortcut';
import {TabDocument, type DraftFrame, type TabEditorWindow} from '../../extensions/notes/browser/tab-document';
import {imageURL as demoImageURL} from './demo-images';
import {tableReviewMarkers} from './table-review';
import {AutosaveScheduler} from './autosave';
import React,{useState} from 'react';
import {createRoot} from 'react-dom/client';
import {EditorView} from '@codemirror/view';
const commands=[['Heading 1','# '],['Heading 2','## '],['Heading 3','### '],['Bullet list','- '],['Numbered list','1. '],['Checklist','- [ ] '],['Columns','> [!col]\n>> [!col-md]\n>> Left column\n>\n>> [!col-md]\n>> Right column'],['Table','| Column A | Column B |\n| -------- | -------- |\n|          |          |'],['Divider','---'],['Image','![]()'],['Quote','> '],['Code block','```\n\n```']];
const noteId = inDesktopNotesPane() ? new URL(location.href).searchParams.get('note') : null;
const frame = inDesktopNotesPane() ? window.frameElement as DraftFrame : undefined;
const local = frame?.draftNote;
const api = new NotesApi(new URL('.', location.href).href);
let tab = noteId ? new TabDocument(api, noteId) : undefined;
const imageURL = (ref: string) => tab ? tab.image(ref) : demoImageURL(ref);
const readState = async () => {
    if (tab) return tab.read();
    if (local) return { text: '', headRev: 1, version: 0, conflicts: [] };
    return fetch('state').then(r=>r.json());
};
let snapshot=await readState(),base=snapshot.headRev,seen=snapshot.version;
const initial=snapshot.text;
let baseText=initial;
function connectDraft() {
    if (tab || !local?.id) return;
    tab = new TabDocument(api, local.id);
    baseText = local.text;
}
let insertAt: number | null=null;
let draft=initial,timer,view,items=[],active=0,dismiss='';
const box=document.querySelector('#popup');
function replace(text,from,to,pos=from+text.length){view.dispatch({changes:{from,to,insert:text},selection:{anchor:pos}});view.focus();refresh()}
const REVISION_KINDS:Record<string,string>={create:"Created",save:"Saved",merge:"Merged",patch:"Edited",restore:"Restored"};
document.addEventListener("insert-block-menu",(event)=>{
    insertAt=event.detail;
    active=0;
    requestAnimationFrame(refresh);
});
document.addEventListener("pointerdown", event=>{
    if(insertAt!==null && !box.contains(event.target) && !event.target.closest(".insert-only")){
        insertAt=null;refresh();
    }
},true);
function choose(i){
 if(insertAt!==null){
    const line=view.state.doc.lineAt(insertAt);
    const value=items[i][1];
    const prefix=line.length?"\n":"";
    insertAt=null;
    replace(prefix+value,line.to,line.to,line.to+prefix.length+(value.startsWith('```')?4:value.startsWith('| Column A')?value.lastIndexOf('\n')+3:value.length));
    return;
 }
 const line=view.state.doc.lineAt(view.state.selection.main.head);const value=items[i][1];replace(value,line.from,line.to,line.from+(value.startsWith('```')?4:value.startsWith('| Column A')?value.lastIndexOf('\n')+3:value.length))}
let selectingText=false;
let dismissedRange;
let lastPointer;
function distanceTo(rect, x, y) {
    return Math.hypot(Math.max(rect.left-x,0,x-rect.right),Math.max(rect.top-y,0,y-rect.bottom));
}
function dismissFormatting() {
    if (!box.classList.contains("format-selection")) return;
    dismissedRange=view.state.selection.main;
    box.classList.remove("format-selection");
    box.replaceChildren();
}
document.addEventListener("pointermove", event => {
    const previous=lastPointer;
    lastPointer={x:event.clientX,y:event.clientY};
    if(selectingText || !box.classList.contains("format-selection")) return;
    const toolbar=box.getBoundingClientRect();
    const distance=distanceTo(toolbar,event.clientX,event.clientY);
    if(distance<5 || (previous && distance<distanceTo(toolbar,previous.x,previous.y))) return;
    const selection=window.getSelection();
    if(selection?.rangeCount && Array.from(selection.getRangeAt(0).getClientRects()).some(
        rect=>distanceTo(rect,event.clientX,event.clientY)<6)) return;
    dismissFormatting();
});
document.documentElement.addEventListener("pointerleave",dismissFormatting);
document.addEventListener("pointerdown",event=>{
 if(event.button===0 && event.target.closest?.(".cm-content") && !event.target.closest?.("button")){
    dismissedRange=undefined;selectingText=true;document.documentElement.classList.add("selecting-note-text");box.replaceChildren();
 }
},true);
function finishSelection(){if(selectingText){selectingText=false;document.documentElement.classList.remove("selecting-note-text");requestAnimationFrame(refresh)}}
document.addEventListener("pointerup",finishSelection,true);
document.addEventListener("pointercancel",finishSelection,true);
window.addEventListener("blur",finishSelection);
function refresh(){
 if(selectingText)return;
 if(!view)return;const s=view.state.selection.main,line=view.state.doc.lineAt(insertAt??s.head),p=view.coordsAtPos(insertAt??s.head);box.replaceChildren();box.classList.remove('format-selection');items=[];if(!p||!view.hasFocus)return;
 box.style.left=Math.max(8,Math.min(innerWidth-180,p.left))+'px';box.style.top=Math.min(innerHeight-260,p.bottom+4)+'px';
 function button(name,fn){const b=document.createElement('button');b.textContent=name;b.onmousedown=e=>e.preventDefault();b.onclick=fn;box.append(b);return b}
 if(insertAt===null&&!s.empty){
    if(!hasFormattingText(view.state.sliceDoc(s.from,s.to)) || dismissedRange?.eq(s))return;
    dismissedRange=undefined;
    box.classList.add("format-selection");
    for(const [name,l,r] of [['Bold','**','**'],['Italic','*','*'],['Link','[','](url)']])button(name,()=>name==="Link"?replace(l+view.state.sliceDoc(s.from,s.to)+r,s.from,s.to):formatSelection(view,l));
    const first=view.coordsAtPos(s.from), last=view.coordsAtPos(s.to);
    if(!first||!last)return;
    const above=first.top-box.offsetHeight-20;
    box.style.top=Math.max(8,above>=8?above:Math.min(innerHeight-box.offsetHeight-8,last.bottom+20))+'px';
    box.style.left=Math.max(8,Math.min(innerWidth-box.offsetWidth-8,p.left))+'px';
    return;
 }
 if(insertAt===null&&!line.text)return;
 if(insertAt===null&&(!/^\/[^/\s]*$/.test(line.text)||s.head!==line.to||dismiss===line.from+line.text))return;
 items=commands.filter(([name])=>name.toLowerCase().includes((insertAt===null?line.text.slice(1):'').toLowerCase()));active=Math.min(active,items.length-1);if(active<0)active=0;
 const groups=[['Text',['Heading 1','Heading 2','Heading 3','Quote','Divider']],['List',['Bullet list','Numbered list','Checklist']],['Advanced',['Image','Code block','Table','Columns']]];
 const nav=document.createElement('nav'),list=document.createElement('div');list.className='command-list';box.append(nav,list);
 const ordered=[];
 for(const [title,names] of groups){
    const matches=names.map(name=>items.find(item=>item[0]===name)).filter(Boolean);
    if(!matches.length)continue;
    const heading=document.createElement('h4');heading.textContent=title;list.append(heading);
    const tab=button(title,()=>{list.scrollTop=heading.offsetTop-list.offsetTop});nav.append(tab);
    for(const item of matches){
        const i=ordered.length;ordered.push(item);
        const row=button(item[0],()=>choose(i));row.className=i===active?'picked':'option';list.append(row);
    }
 }
 items=ordered;
 box.style.left=Math.max(6,Math.min(innerWidth-230,p.left))+'px';
 box.style.top=p.bottom+280<innerHeight?p.bottom+4+'px':Math.max(4,p.top-278)+'px';
 if(active>0)list.querySelector('.picked')?.scrollIntoView({block:'nearest'});

}
document.addEventListener('keydown',e=>{if(!items.length)return;if(!['ArrowDown','ArrowUp','Enter','Escape'].includes(e.key))return;e.preventDefault();e.stopPropagation();if(e.key==='Enter')return choose(active);if(e.key==='Escape'){insertAt=null;const l=view.state.doc.lineAt(view.state.selection.main.head);dismiss=l.from+l.text}else active=(active+(e.key==='ArrowDown'?1:-1)+items.length)%items.length;refresh()},true);
const gridMode=new Compartment();
const inlineMode=new Compartment();
let announce=(text:string)=>{};
// Files dropped anywhere outside the editor are refused without navigating the window.
document.addEventListener("dragover",event=>{
    if(!event.dataTransfer?.types.includes("Files")) return;
    event.preventDefault();
    if(!(event.target as Element).closest?.(".md-editor")) event.dataTransfer.dropEffect="none";
});
document.addEventListener("drop",event=>{
    if(event.dataTransfer?.types.includes("Files")) event.preventDefault();
});
async function storeImage(file:DroppedFile):Promise<string|null>{
    try{
        // A refused image must not leave a blank note behind, so it is read before the draft is saved.
        const image=await prepareImage(new Blob([file.bytes],{type:file.type}));
        if(!tab&&local){
            await local.ensure(true);
            connectDraft();
        }
        if(!tab){announce('The image was not added because the note is not saved.');return null}
        const {path}=await api.uploadImage(tab.id,image.blob);
        return `![](${path})`;
    }catch(error){
        announce(error instanceof ImageRefusal||error instanceof Error?error.message:'The image could not be added.');
        return null;
    }
}
// The editor installs the image preview from this host, so the host carries the resolver too.
const assets={store:storeImage,resolve:imageURL};
const reveal=noteId?checkReveal(new URL(location.href).searchParams.get('block'),new URL(location.href).searchParams.get('heading')):null;
const editorView=()=>{const content=document.querySelector<HTMLElement>('.md-editor > .cm-editor .cm-content');return content?EditorView.findFromDOM(content):null};
// Moves the caret to a block marker or heading and scrolls it into view.
function revealIn(target:EditorView,at:NoteReveal):boolean{
 let pos:number|undefined;
 if(at.block){
  const marker=new RegExp(`(?:^|\\s)\\^${at.block}(?=\\s*$)`);
  for(let n=1;n<=target.state.doc.lines&&pos===undefined;n++){const line=target.state.doc.line(n);if(marker.test(line.text))pos=line.from}
 }else if(at.heading){
  pos=headings(target.state.doc.toString()).find(h=>h.name===at.heading)?.pos;
 }
 if(pos===undefined)return false;
 target.dispatch({selection:{anchor:pos},effects:EditorView.scrollIntoView(pos,{y:'center'})});
 // Line heights are estimated until measured, so the first scroll can land off target.
 for(const wait of [50,300])setTimeout(()=>{if(target.dom.isConnected&&target.state.selection.main.head===pos)target.dispatch({effects:EditorView.scrollIntoView(pos,{y:'center'})})},wait);
 target.focus();
 return true;
}
function revealOnLoad(){
 if(!reveal)return;
 const target=editorView();
 if(!target)return;
 if(revealIn(target,reveal))return;
 say(reveal.block?'That block is not in this note.':'No heading matches that link.');
}
type LinkContext={readonly pos:number;readonly state:{readonly doc:{lineAt(pos:number):{from:number;text:string}}}};
// Offers note titles after [[ . The index answers the query, so the frame only filters by what was typed.
const linkSuggestions=async(context:LinkContext)=>{
 const line=context.state.doc.lineAt(context.pos);
 const typed=/\[\[([^\]\n|#\\]*)$/.exec(line.text.slice(0,context.pos-line.from));
 if(!typed)return null;
 const query=typed[1]??'';
 const found=await api.suggestTitles(query).catch(()=>null);
 if(!found)return null;
 return {from:context.pos-query.length,filter:false,options:found.notes.map(note=>({label:note.title,apply:`${escapeWikiTitle(note.title)}]]`}))};
};
// Moves to a place in the open note: the rendered article in reading view, otherwise the editor.
function revealHere(at:NoteReveal|null){
 const article=document.querySelector<HTMLElement>('article.reading');
 let found=true;
 if(!at){
  if(article)article.scrollIntoView({block:'center'});
  else editorView()?.dispatch({selection:{anchor:0},effects:EditorView.scrollIntoView(0,{y:'center'})});
 }else if(article){
  const marker=at.block?new RegExp(`(?:^|\\s)\\^${at.block}(?=\\s*$)`,'m'):null;
  const places=Array.from(article.querySelectorAll<HTMLElement>(marker?'p,li,h1,h2,h3,h4,h5,h6,td':'h1,h2,h3,h4,h5,h6'));
  const place=places.find(el=>marker?marker.test(el.textContent??''):el.textContent===at.heading);
  place?.scrollIntoView({block:'center'});
  found=!!place;
 }else{
  const here=editorView();
  found=!!here&&revealIn(here,at);
 }
 if(!found)say(at?.block?'That block is not in this note.':'No heading matches that link.');
}
// The Notes page asks for this when the link it was opening points at the note already shown.
window.addEventListener('message',e=>{
 if(e.source!==window.parent||e.origin!==location.origin||e.data?.channel!==NOTE_LINK_CHANNEL||e.data.kind!=='reveal')return;
 revealHere(checkReveal(e.data.reveal?.block,e.data.reveal?.heading));
});
// Link messages clear on the next link click and after a few seconds.
let linkMessage='';
let clearMessage=(_text:string)=>{};
const say=(text:string)=>{linkMessage=text;announce(text);setTimeout(()=>clearMessage(text),6000)};
const openNote=(id:string,reveal:NoteReveal|null,newTab:boolean)=>{
 if(id===noteId){revealHere(reveal);return}
 if(window.parent===window){say('Links to other notes open in the Notes page.');return}
 window.parent.postMessage({channel:NOTE_LINK_CHANNEL,kind:'open',id,newTab,reveal},location.origin);
};
// Notes sharing a title are offered by folder, so the reader picks the one the link meant.
function chooseNote(notes:readonly {id:string;title:string;folder:string}[],pick:(id:string)=>void){
 document.querySelector('.link-choices')?.remove();
 const box=document.createElement('div');
 box.className='link-choices';box.setAttribute('role','dialog');box.setAttribute('aria-label','Choose a note');
 const close=()=>{box.remove();document.removeEventListener('keydown',key,true);document.removeEventListener('mousedown',away,true)};
 const key=(e:KeyboardEvent)=>{if(e.key==='Escape'){e.stopPropagation();close()}};
 const away=(e:MouseEvent)=>{if(!box.contains(e.target as Node))close()};
 const heading=document.createElement('p');heading.textContent='More than one note has that title. Choose one.';box.append(heading);
 for(const note of notes){
  const item=document.createElement('button');item.type='button';
  const name=document.createElement('span');name.textContent=note.title;
  const where=document.createElement('small');where.textContent=note.folder||'No folder';
  item.append(name,where);
  item.addEventListener('click',()=>{close();pick(note.id)});
  box.append(item);
 }
 document.body.append(box);
 document.addEventListener('keydown',key,true);document.addEventListener('mousedown',away,true);
 (box.querySelector('button') as HTMLElement|null)?.focus();
}
// Links to other notes go to the Notes page, which opens them in a tab.
const followLink=async(target:string,options:{newTab:boolean})=>{
 clearMessage(linkMessage);
 const parsed=parseLinkTarget(target);
 if(!parsed){say('That link is not valid.');return}
 if(!parsed.title){revealHere(checkReveal(parsed.blockId,parsed.heading));return}
 const link=await api.resolveLink(target).catch(()=>null);
 if(!link){say('The link could not be followed.');return}
 if(link.status==='missing'){say('No note has that title.');return}
 if(link.status==='ambiguous'){
  if(link.more){say(`More than ${link.notes.length} notes have that title. Rename some so the link can pick one.`);return}
  const wanted=checkReveal(parsed.blockId,parsed.heading);
  chooseNote(link.notes,id=>openNote(id,wanted,options.newTab));
  return;
 }
 if(link.status==='deleted'){say('That block was deleted.');return}
 openNote(link.id,checkReveal(link.block_id,parsed.heading),options.newTab);
};
const extensions=[historyBoundary,wikiExists.of(async target=>{const link=await api.resolveLink(target).catch(()=>null);return !link||link.status!=='missing'}),Prec.highest(emphasisKeys),navigation,Prec.highest(mouseSelection),addGutter,imageResolver.of(imageURL),inlineMode.of([]),gridMode.of([notePreview,tableGrid,colEditor]),EditorView.updateListener.of(u=>{view=u.view;if(u.docChanged){insertAt=null;dismiss='';active=0}requestAnimationFrame(refresh)})];
async function post(path,data){const r=await fetch(path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)});const result=await r.json();if(!r.ok)throw Error(result.error);return result}
document.addEventListener("click",e=>{
 const link=(e.target as Element).closest<HTMLAnchorElement>("a[data-note-heading],a[href^='/follow?title=']");
 if(!link)return;
 // Following the href would replace the editor with a page that does not exist.
 e.preventDefault();
 if(!window.getSelection()?.isCollapsed)return;
 const heading=link.dataset.noteHeading;
 const target=heading===undefined?new URL(link.href).searchParams.get("title"):`#${heading}`;
 if(target)void followLink(target,{newTab:e.metaKey||e.ctrlKey});
},true);
const desktopPane=inDesktopNotesPane();
function App(){
const [theme,setTheme]=useState(localStorage.getItem("notes.theme")||"dark");
React.useLayoutEffect(()=>{if(desktopPane)return followDesktopTheme();
const mq=matchMedia("(prefers-color-scheme: dark)");
const sync=()=>applyTheme(theme==="system"?(mq.matches?"dark":"light"):theme);
sync();localStorage.setItem("notes.theme",theme);if(theme==="system")mq.addEventListener("change",sync);
return ()=>mq.removeEventListener("change",sync)},[theme]);
const [reading,readMode]=useState(false);const [source,mode]=useState(false),[menu,show]=useState(false),[hist,list]=useState(false);const [notice,setNotice]=useState(snapshot.conflicts.length?'Review change':''),[details,inspect]=useState(false),[value,load]=useState(initial),[rows,setRows]=useState([]),[pending,lock]=useState(false);announce=setNotice;clearMessage=text=>setNotice(current=>current===text?'':current);
const [fullWidth,setFullWidth]=useState(false);
// Tags need a saved note. A draft is saved when Tags opens, and its id is read then, not at render.
const [tagNote,setTagNote]=useState<string|undefined>(noteId??undefined);
const [tagging,setTagging]=useState(false);
const openTags=async()=>{
    let id=tagNote??local?.id;
    if(!id&&local){await local.ensure(true);id=local.id}
    if(!id)return;
    setTagNote(id);setTagging(true);show(false);
};
const chooseWidth=(next:boolean)=>{setFullWidth(next);fetch('note-width',{method:'POST',body:JSON.stringify({fullWidth:next})}).catch(()=>{});if(window.parent!==window)window.parent.postMessage({channel:'vera-notes-width-v1',fullWidth:next},location.origin)};
React.useEffect(()=>{fetch('note-width').then(r=>r.ok?r.json():null).then(p=>{if(p&&typeof p.fullWidth==='boolean')setFullWidth(p.fullWidth)}).catch(()=>{})},[]);
const [autosave,setAutosave]=useState(localStorage.getItem('notes.autosave')!=='0');
const [dirty,setDirty]=useState(false),[saving,setSaving]=useState(false);
const editor=React.useRef<MarkdownEditorHandle | null>(null);
function loadText(text:string){editor.current?.setContent(text);load(text)}
function mergeText(text:string){
    if(view){
        const spec=incomingTransaction(view.state,text);
        if(spec)view.dispatch(spec);
    }else editor.current?.setContent(text);
    load(text);
}
// A clean draft takes saved text by itself; the notice only reports it. Other states keep the review path.
const adoptGate=React.useRef({reviewOpen:false,busy:false});
adoptGate.current={reviewOpen:details,busy:pending};
const updatedNotice=React.useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
function adoptClean(latest):boolean{
    if(latest.text===baseText)return false;
    const gate=adoptGate.current;
    if(!adoptsIncoming({draft,baseText,conflicted:latest.conflicts.length>0,reviewOpen:gate.reviewOpen,busy:gate.busy||saveRequest.current!==undefined}))return false;
    base=latest.headRev;
    baseText=draft=latest.text;
    mergeText(latest.text);
    setDirty(false);
    scheduler.current!.changed(false);
    setNotice('Updated');
    clearTimeout(updatedNotice.current);
    updatedNotice.current=setTimeout(()=>setNotice(current=>current==='Updated'?'':current),2000);
    return true;
}
React.useEffect(()=>{
    const sync=(event:StorageEvent)=>{if(event.key==='notes.autosave'||event.key===null)setAutosave(localStorage.getItem('notes.autosave')!=='0')};
    window.addEventListener('storage',sync);
    return ()=>window.removeEventListener('storage',sync);
},[]);
const schedulerGate=React.useRef({enabled:autosave,blocked:false});
schedulerGate.current={enabled:autosave,blocked:pending||details||hist};
const scheduler=React.useRef<AutosaveScheduler | undefined>(undefined);
if (!scheduler.current) scheduler.current=new AutosaveScheduler(()=>{
    const gate=schedulerGate.current;
    if(gate.enabled&&!gate.blocked&&!snapshot.conflicts.length&&localStorage.getItem('notes.autosave')!=='0'&&draft!==baseText)void save();
});
React.useEffect(()=>{scheduler.current!.update(autosave,pending||details||hist||!!snapshot.conflicts.length,draft!==baseText)});
React.useEffect(()=>()=>scheduler.current?.dispose(),[]);
React.useEffect(()=>{if(view)view.dispatch({effects:gridMode.reconfigure(source?[]:[notePreview,tableGrid,colEditor])})},[source]);
React.useEffect(()=>{revealOnLoad()},[]);
const read = readState;
React.useEffect(() => {
    let alive = true;
    let polling = false;
    const timer = setInterval(async () => {
        connectDraft();
        if (polling || (local && !tab)) return;
        polling = true;
        try {
            const next = await read();
            if (alive && next.version > seen) {
                snapshot = next;
                seen = next.version;
                if (!adoptClean(next) && !finishReview(next)) setNotice('Note changed');
                refreshReview(tick => tick + 1);
            }
        } catch {
            // A later poll retries after a disconnect.
        } finally {
            polling = false;
        }
    }, 400);
    return () => { alive = false; clearInterval(timer); };
}, []);
const saveRequest = React.useRef<Promise<boolean> | undefined>(undefined);
const conflictDraft = React.useRef<string | undefined>(undefined);
function save(): Promise<boolean> {
    if (saveRequest.current) return saveRequest.current;
    scheduler.current!.saving();
    saveRequest.current = saveDraft().finally(() => { saveRequest.current = undefined; });
    return saveRequest.current;
}
async function saveDraft() {
    const submitted = draft;
    setSaving(true);
    lock(true);
    try {
        if (local && !tab) {
            await local.ensure();
            if (!local.id) return false;
            connectDraft();
        }
        if (!tab) await post('save', {baseRev: base, text: submitted});
        else if (submitted !== baseText) await tab.save(base, submitted);
        const next = await read();
        snapshot = next;
        seen = next.version;
        if (next.conflicts.length) {
            conflictDraft.current = submitted;
            setNotice('Review change');
            list(false);
            inspect(true);
            return false;
        }
        conflictDraft.current = undefined;
        if (draft === submitted) {
            base = next.headRev;
            baseText = draft = next.text;
            mergeText(next.text);
            setDirty(false);
            setNotice('Saved');
        } else {
            const rebased = rebaseDraft(submitted, draft, next.text);
            if (rebased === undefined) {
                setNotice('Note changed');
            } else {
                base = next.headRev;
                baseText = next.text;
                draft = rebased;
                mergeText(rebased);
                const changed = draft !== baseText;
                setDirty(changed);
                setNotice(changed ? 'Unsaved changes' : 'Saved');
            }
        }
        inspect(false);
        return true;
    } catch (error) {
        scheduler.current!.saving();
        setNotice(error instanceof NotesApiError && error.status === 404 ? 'This note was deleted' : error instanceof Error && error.message ? error.message : 'Could not save note');
        return false;
    } finally {
        setSaving(false);
        lock(false);
    }
}
async function restoreTo(rev){lock(true);try{if(tab)await tab.restore(rev);else await post('restore',{rev});const n=await read();snapshot=n;seen=n.version;base=n.headRev;baseText=n.text;draft=n.text;loadText(n.text);setDirty(false);setNotice(`Restored revision ${rev}`);list(false)}catch(e){setNotice(e.message)}finally{lock(false)}}
async function resolve(c,choice){
    const previousBase=conflictDraft.current??baseText;
    const previousDraft=draft;
    try {
        if(tab) await tab.resolve(c.id,choice); else await post('resolve',{conflict:c.id,choice});
        const n=await read();
        snapshot=n;seen=n.version;
        const rebased=rebaseDraft(previousBase,previousDraft,n.text);
        if(rebased===undefined){
            conflictDraft.current=undefined;
            scheduler.current!.changed(draft!==baseText);
            inspect(!!n.conflicts.length);
            setNotice(n.conflicts.length?'Review change':n.headRev===base?'Unsaved changes':'Note changed');
            return;
        }
        base=n.headRev;baseText=n.text;draft=rebased;mergeText(rebased);
        conflictDraft.current=n.conflicts.length?n.text:undefined;
        const changed=draft!==baseText;
        setDirty(changed);
        scheduler.current!.changed(changed);
        inspect(!!n.conflicts.length);
        setNotice(n.conflicts.length?'Review change':changed?'Unsaved changes':'Saved');
    }catch(e){setNotice(e.message)}
}
async function flushDraft(): Promise<boolean> {
    connectDraft();
    let inFlight = saveRequest.current;
    if (pending && !inFlight) return false;
    while (inFlight || draft !== baseText) {
        if (!inFlight && snapshot.conflicts.length) return false;
        if (!await (inFlight ?? save())) return false;
        inFlight = saveRequest.current;
    }
    return true;
}
React.useEffect(() => {
    if (tab || local) (window as TabEditorWindow).noteTab = {
        flush: flushDraft,
        context: () => window.getSelection()?.toString() || draft,
        text: () => draft,
        dispose: () => {
            delete (window as TabEditorWindow).noteTab;
            root.unmount();
        },
    };
    function shortcut(event: KeyboardEvent) {
        if (event.isComposing) return;
        if (event.key === 'Escape' && (details || hist)) {
            event.preventDefault();
            inspect(false);
            list(false);
            view?.focus();
        }
        if ((event.metaKey || event.ctrlKey) && event.shiftKey && !event.altKey && (event.code === 'KeyN' || event.key.toLowerCase() === 'n')) {
            if (window.parent === window) return;
            event.preventDefault();
            window.parent.postMessage({channel: NOTE_SHORTCUT_CHANNEL, shortcut: 'new-note'}, location.origin);
            return;
        }
        if (isSaveChord(event)) {
            event.preventDefault();
            if (!event.repeat && (!pending || saveRequest.current)) {
                if (snapshot.conflicts.length) {
                    setNotice('Review change');
                    list(false);
                    inspect(true);
                } else if (draft === baseText && !saveRequest.current) {
                    void save();
                } else {
                    void flushDraft();
                }
            }
        }
    }
    window.addEventListener('keydown', shortcut, true);
    return () => window.removeEventListener('keydown', shortcut, true);
});
const [inline,setInline]=useState(localStorage.getItem("notes.inline")==="1");
const [reviewTick, refreshReview] = useState(0);
function finishReview(latest) {
    if (latest.conflicts.length || !hunks(baseText,latest.text).every(group=>
        group.every(edit=>inspectDraft(baseText,draft,edit).state==="applied"))) return false;
    base = latest.headRev;
    baseText = latest.text;
    setDirty(draft!==latest.text);
    inspect(false);
    setNotice(draft===latest.text ? "Saved" : "Draft up to date");
    return true;
}
const [shining,setShining]=useState<Set<string>>(()=>new Set());
async function accept(group: Edit[]) {
    lock(true);
    try {
        const latest = await read();
        snapshot = latest;
        seen = latest.version;
        const matches = hunks(baseText,latest.text).some(candidate => JSON.stringify(candidate) === JSON.stringify(group));
        if (!matches) {setNotice("Saved change updated"); refreshReview(x=>x+1); return}
        const changes = [];
        for (const edit of group) {
            const result = applyIncoming(baseText,latest.text,draft,edit);
            if (result.state === "applied") continue;
            if (result.state !== "ready") {setNotice("Review your draft");return}
            changes.push({from:result.from,to:result.to,insert:edit.insert});
        }
        view.dispatch({changes});
        if(details && changes.length){
            const id=JSON.stringify([latest.headRev,group]);
            setShining(previous=>new Set([...previous,id]));
            setTimeout(()=>{
                setShining(previous=>{const next=new Set(previous);next.delete(id);return next});
                if(snapshot.version===latest.version && finishReview(latest))view.focus();
            },matchMedia("(prefers-reduced-motion: reduce)").matches?150:750);
            return;
        }
        const finished=finishReview(latest);
        if (!finished) {
            setNotice("Note changed");
            refreshReview(tick=>tick+1);
        }
        if (finished || !details) requestAnimationFrame(()=>view.focus());
    } catch(e) {setNotice(e.message)} finally {lock(false)}
}
React.useEffect(()=>{
    if(view) view.dispatch({effects:inlineMode.reconfigure(inline && !snapshot.conflicts.length
        ? [markers(baseText,snapshot.text,draft,accept),tableReview.of(tableReviewMarkers({base:baseText,saved:snapshot.text,apply:accept}))] : [])});
},[inline, seen, reviewTick, value, details, pending]);
const unsaved=!autosave&&dirty;
const chooseMode=(next:boolean)=>{readMode(false);mode(next);requestAnimationFrame(()=>editor.current?.focus())};
return <>
    <header className={desktopPane?"pane":undefined}>
        {!desktopPane&&"Notes"}
        <ModeSwitch source={source} onChoose={chooseMode}/>
        <button aria-label="Note menu" onClick={()=>show(!menu)}>···</button>
        {menu&&<aside>
            {!desktopPane&&<label>Theme <select value={theme} onChange={e=>setTheme(e.target.value)}>{BUILTIN_THEME_REGISTRY.map(t=><option key={t.name} value={t.name}>{t.label}</option>)}<option value="system">System</option></select></label>}
            <button className="autosave-toggle" aria-pressed={autosave} onClick={()=>{setAutosave(!autosave);localStorage.setItem('notes.autosave',autosave?'0':'1');show(false)}}>Save automatically<span aria-hidden="true">{autosave?'On':'Off'}</span></button>
            <button aria-pressed={inline} onClick={()=>{setInline(!inline);localStorage.setItem("notes.inline",inline?"0":"1");show(false)}}>{inline?"Hide gutter changes":"Show gutter changes"}</button>
            <button onClick={()=>{readMode(!reading);show(false)}}>{reading?"Resume editing":"Reading view"}</button>
            <button className="autosave-toggle" aria-pressed={fullWidth} onClick={()=>{chooseWidth(!fullWidth);show(false)}}>Full width<span aria-hidden="true">{fullWidth?'On':'Off'}</span></button>
            {(noteId||local)&&<button onClick={openTags}>Tags…</button>}
            <button onClick={async()=>{setRows(tab ? await tab.history() : local ? [] : await fetch('history').then(r=>r.json()));list(true);show(false)}}>History</button>
        </aside>}
    </header>{tagging&&tagNote&&<TagsPanel api={api} note={tagNote} onClose={()=>setTagging(false)}/>}<main className={fullWidth?'full-width':undefined}>{(notice||unsaved)&&<section role="status" className={notice==='Saved'&&!unsaved&&!snapshot.conflicts.length&&snapshot.headRev===base?'toast passing':'toast'}>{notice}{unsaved&&notice!=='Unsaved changes'&&<> {notice&&' · '}Unsaved changes</>} {(snapshot.conflicts.length>0||snapshot.headRev!==base)&&<button onClick={()=>inspect(!details)}>View change</button>}</section>}<div hidden={reading}><MarkdownEditor ref={editor} flavour={notesFlavor} assets={assets} links={linkSuggestions} onFollowLink={followLink} value={initial} readOnly={(pending&&!saving)||details} sourceMode={source} onSourceModeChange={mode} extensions={extensions} onChange={s=>{if(s===draft)return;draft=s;if(local&&!local.id)frame!.dispatchEvent(new CustomEvent('notes-edit',{detail:s}));const changed=draft!==baseText;setDirty(changed);scheduler.current!.changed(changed);if(!snapshot.conflicts.length&&snapshot.headRev===base)setNotice(changed?'Unsaved changes':'Saved')}}/></div>{reading&&<article className="reading" dangerouslySetInnerHTML={{__html:renderNote(draft,imageURL)}}/>}</main>{details&&<dialog open><button onClick={()=>inspect(false)}>Close</button><h2>Saved changes</h2><div className="change-list" aria-label="Changes since you opened this revision">{hunks(baseText,snapshot.text).map(group=>{
    const {before,after}=preview(baseText,group);
    const states=group.map(edit=>inspectDraft(baseText,draft,edit));
    const overlap=states.some(r=>r.state==="overlap");
    const applied=states.every(r=>r.state==="applied");
    return <section className="change-card" key={group[0].from}>
        {before&&<pre className="previous"><span aria-hidden="true">−</span><code>{before}</code></pre>}
        {after&&<pre className="incoming"><span aria-hidden="true">+</span><code>{after}</code></pre>}
        {!snapshot.conflicts.length&&<footer>{overlap?<div>Your draft also changed here{states.map((r,i)=>r.state==="overlap"&&<code key={i}>{r.local.insert||"(deleted)"}</code>)}</div>:applied?<span className={shining.has(JSON.stringify([snapshot.headRev,group]))?"applied-shine":undefined}>Applied to draft</span>:<button disabled={pending} onClick={()=>accept(group)}>Apply to draft</button>}</footer>}
    </section>
})}</div>{snapshot.conflicts.map(c=><section key={c.id}><p>Your submitted edit: {c.mine}</p>{c.suggested&&<button onClick={()=>resolve(c,'suggested')}>Use {c.suggested}</button>}<button onClick={()=>resolve(c,'theirs')}>Keep saved</button><button onClick={()=>resolve(c,'mine')}>Use my edit</button></section>)}</dialog>}{hist&&<dialog open><button onClick={()=>list(false)}>Close</button><h2>History</h2><ol className="revision-list">{rows.map(v=><li key={v.rev}><span>Revision {v.rev}</span><span>{REVISION_KINDS[v.kind]??v.kind} · {new Date(v.createdAt).toLocaleString([],{month:"short",day:"numeric",hour:"numeric",minute:"2-digit"})}</span>{v.rev!==base&&<button disabled={pending||draft!==baseText} title={draft!==baseText?"Save or discard your edits first":undefined} onClick={()=>restoreTo(v.rev)}>Restore</button>}</li>)}</ol></dialog>}</>}
const root = createRoot(document.getElementById('app'));
root.render(<App/>);
