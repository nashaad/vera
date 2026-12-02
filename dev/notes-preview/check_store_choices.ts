import { strict as assert } from "node:assert";
import { NotesStore } from "../../extensions/notes/store.ts";

const store = NotesStore.open(":memory:");
const original = "Launch Monday\n\nKeep these bytes.\n\nShip Monday\n";
const choices = ["mine", "theirs", "suggested"] as const;
const results = { mine: "Monday with toasts", theirs: "Friday", suggested: "Friday with toasts" };

for (const first of choices) {
    for (const second of choices) {
        for (const reverse of [false, true]) {
            const { id } = store.create({ title: "Launch", text: original, author: "one" });
            const { headRev: baseRev } = store.read(id);
            store.save({ id, baseRev, text: original.replaceAll("Monday", "Friday"), author: "one" });
            store.save({ id, baseRev, text: original.replaceAll("Monday", "Monday with toasts"), author: "two" });
            const conflicts = store.conflicts(id, { state: "open" }).conflicts;
            assert.equal(conflicts.length, 2);
            for (const conflict of reverse ? [...conflicts].reverse() : conflicts) {
                const choice = conflict.mine.startsWith("Launch") ? first : second;
                store.resolve({ conflict: conflict.id, choice, author: "two" });
            }
            assert.equal(store.conflicts(id, { state: "open" }).conflicts.length, 0);
            assert.equal(store.read(id).text, `Launch ${results[first]}\n\nKeep these bytes.\n\nShip ${results[second]}\n`);
        }
    }
}
console.log("18 combinations passed");
