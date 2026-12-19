import { expect, test } from "bun:test";
import { assessFacts } from "../../src/health/facts.ts";
import { healthInput, task, waitsOn } from "./helpers.ts";

function linksIn(tasks: ReturnType<typeof task>[]) {
    return assessFacts(healthInput(tasks)).possibleLinks;
}

test("@core a plain mention is not a link", () => {
    const links = linksIn([
        task("mbp-97"),
        task("mbp-16"),
        task("mbp-17"),
        task("mbp-19", { body: "(line 19) for mbp-97.\nRelated: mbp-16 and mbp-17." }),
    ]);
    expect(links).toEqual([]);
});

test("a before-sentence gives an unclear possible link with the sentence as quote", () => {
    const sentence = "Out: building any of it before the mbp-445 trials say which direction wins.";
    const links = linksIn([task("mbp-445"), task("mbp-446", { body: sentence })]);
    expect(links).toEqual([
        { task: "mbp-446", waitsOn: "mbp-445", direction: "unclear", quote: sentence, foundIn: "mbp-446" },
    ]);
});

test("words that only order two things give unclear links, negated or not", () => {
    const links = linksIn([
        task("mbp-1", { body: "Do not start until mbp-2 lands. Seen after mbp-3. Follows mbp-4. Should wait for mbp-5." }),
        task("mbp-2"),
        task("mbp-3"),
        task("mbp-4"),
        task("mbp-5"),
    ]);
    expect(links.map(link => [link.waitsOn, link.direction])).toEqual([
        ["mbp-2", "unclear"],
        ["mbp-3", "unclear"],
        ["mbp-4", "unclear"],
        ["mbp-5", "unclear"],
    ]);
});

test("waiting words, blocks and unblocks give waits links; a list joins ids with commas and and/or", () => {
    const links = linksIn([
        task("mbp-1", { body: "Waiting on mbp-2 for the spec. Depends on mbp-3, mbp-4 and mbp-5 or mbp-6." }),
        task("mbp-7", { body: "This blocks mbp-8. Also unblocks mbp-9." }),
        task("mbp-2"),
        task("mbp-3"),
        task("mbp-4"),
        task("mbp-5"),
        task("mbp-6"),
        task("mbp-8"),
        task("mbp-9"),
    ]);
    expect(links.map(link => [link.task, link.waitsOn, link.direction])).toEqual([
        ["mbp-1", "mbp-2", "waits"],
        ["mbp-1", "mbp-3", "waits"],
        ["mbp-1", "mbp-4", "waits"],
        ["mbp-1", "mbp-5", "waits"],
        ["mbp-1", "mbp-6", "waits"],
        ["mbp-8", "mbp-7", "waits"],
        ["mbp-9", "mbp-7", "waits"],
    ]);
});

test("negated waiting phrases give nothing", () => {
    const links = linksIn([
        task("mbp-1", { body: "Does not depend on mbp-2. No longer waits on mbp-3. Not blocked by mbp-4." }),
        task("mbp-2"),
        task("mbp-3"),
        task("mbp-4"),
    ]);
    expect(links).toEqual([]);
});

test("under a Depends on heading every open id is a waits link until the next heading; checked items are skipped", () => {
    const links = linksIn([
        task("mbp-1", { body: "## Depends on\n- mbp-2\n- [x] mbp-3\n\n## Notes\nmbp-4 is related." }),
        task("mbp-2"),
        task("mbp-3"),
        task("mbp-4"),
    ]);
    expect(links.map(link => [link.task, link.waitsOn, link.direction])).toEqual([["mbp-1", "mbp-2", "waits"]]);
});

test("a list item that starts with a task id is the subject, and its text is read for links", () => {
    const links = linksIn([
        task("mbp-9", { body: "- [ ] mbp-5 Add send (after mbp-2, mbp-3)" }),
        task("mbp-2"),
        task("mbp-3"),
        task("mbp-5"),
    ]);
    expect(links.map(link => [link.task, link.waitsOn, link.foundIn])).toEqual([
        ["mbp-5", "mbp-2", "mbp-9"],
        ["mbp-5", "mbp-3", "mbp-9"],
    ]);
});

test("fenced code and recorded links or paths give nothing", () => {
    const fenced = linksIn([task("mbp-1", { body: "```\nafter mbp-2\n```" }), task("mbp-2")]);
    expect(fenced).toEqual([]);
    const recorded = linksIn([
        task("mbp-1", { body: "after mbp-2", waitsOn: [waitsOn("mbp-3")] }),
        task("mbp-3", { waitsOn: [waitsOn("mbp-2")] }),
        task("mbp-2"),
    ]);
    expect(recorded).toEqual([]);
});

test("one entry per pair, and waits wins over unclear with its own quote", () => {
    const links = linksIn([
        task("mbp-1", { body: "Before mbp-2 lands.\nBlocked by mbp-2." }),
        task("mbp-2"),
    ]);
    expect(links).toEqual([
        { task: "mbp-1", waitsOn: "mbp-2", direction: "waits", quote: "Blocked by mbp-2.", foundIn: "mbp-1" },
    ]);
});

test("a one-megabyte single-line body is read in one pass", () => {
    const body = `${"word ".repeat(200_000)}after mbp-2.`;
    const links = linksIn([task("mbp-1", { body }), task("mbp-2")]);
    expect(links.length).toBe(1);
    expect(links[0]?.quote).toContain("after mbp-2.");
    expect(links[0]?.quote.length).toBeLessThanOrEqual(200);
});

function pairsIn(body: string): string[] {
    const links = linksIn([task("mbp-1", { body }), task("mbp-2"), task("mbp-3")]);
    return links.map(link => `${link.task} ${link.direction} ${link.waitsOn}`);
}

test("a label with a colon names its prerequisites", () => {
    expect(pairsIn("Depends on: mbp-2")).toEqual(["mbp-1 waits mbp-2"]);
    expect(pairsIn("**Blocked by:** mbp-2, mbp-3")).toEqual(["mbp-1 waits mbp-2", "mbp-1 waits mbp-3"]);
    expect(pairsIn("**Depends on**: mbp-2")).toEqual(["mbp-1 waits mbp-2"]);
    expect(pairsIn("Blocks: mbp-2")).toEqual(["mbp-2 waits mbp-1"]);
});

test("a colon or closing bracket after other words ends the clause", () => {
    expect(pairsIn("Once it ships: mbp-2 is free.")).toEqual([]);
    expect(pairsIn("Blocked by the parser: mbp-2 has notes.")).toEqual([]);
    expect(pairsIn("(waits on the parser) mbp-2 has notes.")).toEqual([]);
});

test("an id more than 40 characters after the waiting words is not their prerequisite", () => {
    expect(pairsIn(`Waits on ${"x".repeat(30)} mbp-2`)).toEqual(["mbp-1 waits mbp-2"]);
    expect(pairsIn(`Waits on ${"x".repeat(45)} mbp-2`)).toEqual([]);
});

test("negations with a curly apostrophe, nothing, none and without give nothing", () => {
    expect(pairsIn("This doesn’t depend on mbp-2.")).toEqual([]);
    expect(pairsIn("This doesn't depend on mbp-2.")).toEqual([]);
    expect(pairsIn("Nothing here depends on mbp-2.")).toEqual([]);
    expect(pairsIn("None are blocked by mbp-2.")).toEqual([]);
    expect(pairsIn("Can ship without waiting on mbp-2.")).toEqual([]);
    expect(pairsIn("Depends on: none, mbp-2 is related.")).toEqual([]);
});

test("a possessive id still names its task", () => {
    expect(pairsIn("Depends on mbp-2's parser.")).toEqual(["mbp-1 waits mbp-2"]);
    expect(pairsIn("Depends on mbp-2’s parser.")).toEqual(["mbp-1 waits mbp-2"]);
});

test("a body with CRLF line ends reads like one with LF", () => {
    expect(pairsIn("## Depends on\r\n- [x] mbp-2\r\n- [ ] mbp-3\r\n")).toEqual(["mbp-1 waits mbp-3"]);
});

test("code on one line between fence marks does not hide the text after it", () => {
    expect(pairsIn("```bun test```\nDepends on mbp-2.")).toEqual(["mbp-1 waits mbp-2"]);
});

test("a fence closes only on its own marker", () => {
    expect(pairsIn("~~~\n```\nDepends on mbp-2.\n~~~\nDepends on mbp-3.")).toEqual(["mbp-1 waits mbp-3"]);
    expect(pairsIn("````md\n```ts\nDepends on mbp-2.\n```\n````\nDepends on mbp-3.")).toEqual(["mbp-1 waits mbp-3"]);
});

test("a list item that starts with a closed task's id says nothing about the task that holds it", () => {
    expect(pairsIn("- mbp-77 depends on mbp-2")).toEqual([]);
});
