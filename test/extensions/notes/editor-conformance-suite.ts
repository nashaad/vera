import { expect, test } from "bun:test";
import { examples } from "../../fixtures/notes/examples.ts";

type MaybePromise<T> = T | Promise<T>;

export interface EditorConformanceAdapter {
    text(): MaybePromise<string>;
    edit(from: number, to: number, insert: string): MaybePromise<void>;
    paste(from: number, to: number, insert: string): MaybePromise<void>;
    cleanup(): MaybePromise<void>;
}

export type OpenConformanceEditor = (text: string) => MaybePromise<EditorConformanceAdapter>;

export function runEditorConformance(name: string, open: OpenConformanceEditor): void {
    const local: readonly [string, string, string, string, string][] = [
        ["A", examples.A.base, examples.A.ops[0]!.anchor, examples.A.ops[0]!.text, examples.A.expected],
        ["F", examples.F.base, "first 50 teams", "first 80 teams", examples.F.mine],
        ["G", examples.G.head, examples.G.ops[0]!.anchor, examples.G.ops[0]!.text, examples.G.expected],
        ["H", examples.H.base, "The launch is Friday.", "The launch is Tuesday.", examples.H.mine],
        ["I", examples.I.base, "The launch is Friday.", "The launch is Friday, pending legal.", examples.I.mine],
        ["J", examples.J.base, "- Order swag", "- Order swag (200 shirts)", examples.J.mine],
        ["K", examples.K.base, "- Order swag", "- Order swag\n- Hire a photographer", examples.K.mine],
        ["M", examples.M.base, "The launch is Monday, pending legal.", examples.M.input, examples.M.expected],
        ["O", examples.O.base, examples.O.anchor, examples.O.input, examples.O.expected],
        ["P", examples.P.base, "- Send invites", "- Send invites by Monday", examples.P.mine],
    ];
    for (const [example, text, before, after, expected] of local) {
        test(`@core ${name} example ${example}: local edit`, async () => {
            const editor = await open(text);
            try {
                const from = text.indexOf(before);
                expect(from).toBeGreaterThanOrEqual(0);
                await editor.edit(from, from + before.length, after);
                expect(await editor.text()).toBe(expected);
            } finally { await editor.cleanup(); }
        });
    }

    test(`@core ${name} example C: insertion and deletion`, async () => {
        const editor = await open(examples.C.base);
        try {
            for (const op of examples.C.ops) {
                const text = await editor.text();
                const from = text.indexOf(op.anchor);
                expect(from).toBeGreaterThanOrEqual(0);
                const start = op.op === "insert_after" ? from + op.anchor.length : from;
                const end = op.op === "insert_after" ? start : from + op.anchor.length;
                await editor.edit(start, end, op.text);
            }
            expect(await editor.text()).toBe(examples.C.expected);
        } finally { await editor.cleanup(); }
    });

    test(`@core ${name} example L: cut and move a section`, async () => {
        const text = examples.L.base;
        const start = text.indexOf("## Checklist");
        const end = text.indexOf("## Risks");
        expect(start).toBeGreaterThanOrEqual(0);
        expect(end).toBeGreaterThan(start);
        const editor = await open(text);
        try {
            await editor.edit(start, end, "");
            const position = (await editor.text()).length;
            await editor.paste(position, position, `\n${text.slice(start, end)}`);
            expect(await editor.text()).toBe(examples.L.head);
        } finally { await editor.cleanup(); }
    });

    test(`@core ${name} example M: preserve the ID across a split`, async () => {
        const editor = await open(examples.M.base);
        try {
            await editor.edit(0, 0, "Unrelated words.\n");
            expect(await editor.text()).toBe(examples.M.splitExpected);
        } finally { await editor.cleanup(); }
    });

    test(`@core ${name} preserves untouched bytes and IDs`, async () => {
        for (const raw of ["\uFEFF🪶  \r\n\r\n- crow\t ^crow-1\r\nlast", "a\r\nb\nc  \n\n^block\n", "a\rb\r"]) {
            const editor = await open(raw);
            try {
                expect(Buffer.from(await editor.text())).toEqual(Buffer.from(raw));
                await editor.edit(0, 0, "x");
                expect(Buffer.from(await editor.text())).toEqual(Buffer.from(`x${raw}`));
            } finally { await editor.cleanup(); }
        }
    });

    test(`@core ${name} preserves every other byte when changing one word`, async () => {
        const raw = "\uFEFF🪶  \r\n\r\nThe crow watches the tide.  ^sails\r\nlast\t";
        const start = raw.indexOf("crow");
        const end = start + "crow".length;
        const editor = await open(raw);
        try {
            await editor.edit(start, end, "raven");
            const saved = Buffer.from(await editor.text());
            const before = Buffer.from(raw.slice(0, start));
            const after = Buffer.from(raw.slice(end));
            expect(saved.subarray(0, before.length)).toEqual(before);
            expect(saved.subarray(before.length, before.length + Buffer.byteLength("raven"))).toEqual(Buffer.from("raven"));
            expect(saved.subarray(before.length + Buffer.byteLength("raven"))).toEqual(after);
        } finally { await editor.cleanup(); }
    });

    test(`@core ${name} preserves untouched IDs and does not generate IDs`, async () => {
        const editor = await open("one ^original\ntwo\n");
        try {
            await editor.edit(0, 3, "ONE");
            expect(await editor.text()).toBe("ONE ^original\ntwo\n");
            const end = (await editor.text()).length;
            await editor.edit(end, end, "new paragraph\n");
            expect(await editor.text()).toBe("ONE ^original\ntwo\nnew paragraph\n");
        } finally { await editor.cleanup(); }
    });

    test(`@core ${name} removes a pasted duplicate ID and leaves the original intact`, async () => {
        const editor = await open("keep ^sails\n");
        try {
            const end = (await editor.text()).length;
            await editor.paste(end, end, "keep ^sails\n");
            expect(await editor.text()).toBe("keep ^sails\nkeep\n");
        } finally { await editor.cleanup(); }
    });

    test(`${name} retains an ID when a paragraph is cut and moved`, async () => {
        const editor = await open("first ^one\nsecond ^two\n");
        try {
            await editor.edit(0, "first ^one\n".length, "");
            const end = (await editor.text()).length;
            await editor.paste(end, end, "first ^one\n");
            expect(await editor.text()).toBe("second ^two\nfirst ^one\n");
        } finally { await editor.cleanup(); }
    });

    test(`${name} does not trim unrelated whitespace from pasted content`, async () => {
        const editor = await open("line ^id\n");
        try {
            const end = (await editor.text()).length;
            await editor.paste(end, end, "line    ^id\n\n  ");
            expect(await editor.text()).toBe("line ^id\nline   \n\n  ");
        } finally { await editor.cleanup(); }
    });

    test(`@core ${name} preserves a note at the 1 MiB limit`, async () => {
        const text = `${"crow\n".repeat(209715)}x`;
        expect(Buffer.byteLength(text)).toBe(1024 * 1024);
        const editor = await open(text);
        try {
            expect(await editor.text()).toBe(text);
            await editor.edit(1, 2, "R");
            expect(await editor.text()).toBe(`cRow\n${text.slice(5)}`);
        } finally { await editor.cleanup(); }
    });
}
