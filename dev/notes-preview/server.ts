import {NotesStore} from "../../extensions/notes/store.ts";
const s=NotesStore.open(process.env.NOTES_DB||import.meta.dir+"/trial.sqlite");
const id=s.list().notes[0]?.id??s.create({title:"Launch plan",text:"# Launch plan\n\nLaunch Monday\n\n",author:"person"}).id;
let version=0;
const app=Bun.serve({hostname:"127.0.0.1",port:Number(process.env.NOTES_PORT||0),async fetch(req){
 const url=new URL(req.url);if(url.pathname==="/")return new Response(Bun.file(import.meta.dir+"/live.html"));
 if(url.pathname==="/state")return Response.json({...s.read(id),version,conflicts:s.conflicts(id,{state:"open"}).conflicts});
 if(url.pathname==="/history")return Response.json(s.history(id).revisions);
 if(req.method!=="POST"||req.headers.get("origin")!==url.origin||req.headers.get("content-type")!=="application/json")return new Response(null,{status:403});
 const data=await req.json();try{let result;if(url.pathname==="/save")result=s.save({id,baseRev:data.baseRev,text:data.text,author:data.author==="trial"?"trial":"person"});else if(url.pathname==="/restore")result=s.restore({id,rev:data.rev,author:"person"});else if(url.pathname==="/resolve")result=s.resolve({conflict:data.conflict,choice:data.choice,author:"person"});else return new Response(null,{status:404});version++;return Response.json(result)}catch(e){return Response.json({error:e.message},{status:409})}
}});console.log(app.url.href)
