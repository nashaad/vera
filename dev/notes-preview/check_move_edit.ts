import { NotesStore } from "../../extensions/notes/store.ts";

const store = NotesStore.open(":memory:");
const failures: string[] = [];
for (const [label, paragraph, before, after] of [
    ["plain", "Launch Monday", "Monday", "Friday"],
    ["explicit ID", "Launch Monday ^launch", "Monday", "Friday"],
    ["multiline", "Launch Monday\nBring toast", "Monday", "Friday"],
    ["fenced code", "```bash\necho 1\n```", "1", "2"],
    ["duplicate", "Launch Monday", "Monday", "Friday"],
    ["interior edit", "Launch Monday", "Second", "Middle"],
    ["destination edit", "Launch Monday", "Third", "Last"],
]) {
    const paragraphs = [paragraph, label === "duplicate" ? paragraph : "Second paragraph", "Third paragraph"];
    const base = paragraphs.join("\n\n");
    const moved = [paragraphs[1], paragraphs[2], paragraphs[0]].join("\n\n");
    const expected = [label === "interior edit" ? paragraphs[1].replace(before,after) : paragraphs[1], paragraphs[2].replace(before,after), paragraphs[0].replace(before,after)].join("\n\n");
    for (const moveFirst of [true,false]) {
        const title = label + (moveFirst ? " move first" : " edit first");
        const note = store.create({title, text:base, author:"setup"});
        const changes = [moved, base.replace(before,after)];
        if (!moveFirst) changes.reverse();
        for (const [i,text] of changes.entries()) store.save({id:note.id,baseRev:note.headRev,text,author:String(i)});
        const actual = store.read(note.id)!.text;
        const conflicts = store.conflicts(note.id,{state:"open"}).conflicts;
        const clean = actual === expected && conflicts.length === 0;
        console.log(title, clean ? "combined" : JSON.stringify({actual,conflicts:conflicts.map(c=>({base:c.base,mine:c.mine,kept:c.kept}))}));
        if (!clean) failures.push(title);
    }
}
if (failures.length) process.exitCode=1;
