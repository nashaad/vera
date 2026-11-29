import { mountEditor } from "../src";

const text = [
    "# Crow notes",
    "",
    "A **bold** word and a [link](https://example.com).",
    "",
    "> [!tip] A callout",
    "> The note stays markdown. ^crow-1",
    "",
    "- [ ] Check this task",
    "- [x] Finished task",
    "",
    "| Cargo | Count |",
    "| --- | --- |",
    "| Maps | 2 |",
    "",
    "```demo",
    "old",
    "```",
    "",
    "![[crow]]",
    "",
    "---",
].join("\n");

const parent = document.getElementById("editor");
if (!parent) {
    throw new Error("Missing editor container");
}

mountEditor(parent, {
    text,
    widgets: {
        demo: context => {
            const button = document.createElement("button");
            button.textContent = context.source.includes("old") ? "Change block text" : "Changed block text";
            button.onclick = () => context.replace(context.source.replace("old", "new"));
            return button;
        },
    },
    resolveEmbed: target => {
        const element = document.createElement("div");
        element.textContent = `Embed: ${target}`;
        return element;
    },
});
