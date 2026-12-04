import assert from "node:assert/strict";
import { NotesStore } from "../../extensions/notes/store.ts";

const store = NotesStore.open(":memory:");
const choices = ["mine", "theirs", "suggested"] as const;
let runs = 0;
for (const first of choices) {
    for (const second of choices) {
        for (const third of choices) {
            for (const starter of [0, 1]) {
                let line = "Launch Monday";
                let tail = "\n\n1. one\n2. two\n\n> nice one m8\n";
                const { id } = store.create({ title: "Relay", text: line + tail, author: "A" });
                for (const [round, choice] of [first, second, third].entries()) {
                    const leader = (starter + round) % 2 ? "A" : "B";
                    const follower = leader === "A" ? "B" : "A";
                    const baseRev = store.read(id).headRev;
                    const day = ["Friday", "Thursday", "Tuesday"][round];
                    const saved = line.replace(/^Launch \w+/, "Launch " + day);
                    const addition = [" with toast", " at noon", " outside"][round];
                    const draft = line + addition;
                    store.save({ id, baseRev, text: saved + tail, author: leader });
                    store.save({ id, baseRev, text: draft + tail, author: follower });
                    const [conflict] = store.conflicts(id, { state: "open" }).conflicts;
                    assert.ok(conflict);
                    assert.equal(conflict.suggested, saved + addition);
                    // A newer save arrives while the other writer considers the choice.
                    tail += "Follow-up " + round + "\n";
                    store.save({ id, baseRev: store.read(id).headRev, text: saved + tail, author: leader });
                    store.resolve({ conflict: conflict.id, choice, author: follower });
                    line = choice === "theirs" ? saved : choice === "mine" ? draft : saved + addition;
                    assert.equal(store.read(id).text, line + tail);
                    const resolvedRev = store.read(id).headRev;
                    assert.throws(() => store.resolve({ conflict: conflict.id, choice, author: leader }));
                    assert.equal(store.read(id).headRev, resolvedRev);
                    assert.equal(store.conflicts(id, { state: "open" }).conflicts.length, 0);
                }
                runs++;
            }
        }
    }
}
console.log(runs, "three-round relays passed");

for (const choice of choices) {
    const { id } = store.create({ title: "Changed during review", text: "Launch Monday", author: "A" });
    const baseRev = store.read(id).headRev;
    store.save({ id, baseRev, text: "Launch Friday", author: "A" });
    store.save({ id, baseRev, text: "Launch Monday with toast", author: "B" });
    const [shown] = store.conflicts(id, { state: "open" }).conflicts;
    store.save({ id, baseRev: store.read(id).headRev, text: "Launch Sunday", author: "A" });
    try {
        store.resolve({ conflict: shown.id, choice, author: "B" });
        console.log("Earlier choice", choice, "accepted; stored:", JSON.stringify(store.read(id).text));
    } catch (error) {
        console.log("Earlier choice", choice, "rejected:", String(error));
    }
}
