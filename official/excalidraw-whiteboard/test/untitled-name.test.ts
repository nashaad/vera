import { describe, expect, test } from "bun:test";
import { createDrawing, untitledName } from "../extension/page";

const TIME = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });
const DATE = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" });

describe("untitled drawing names", () => {
    test("a name is the prefix followed by the time, then the date", () => {
        const now = new Date(2026, 11, 22, 10, 31);
        expect(untitledName(now)).toBe(`Untitled · ${TIME.format(now)}, ${DATE.format(now)}`);
    });

    test("names differ for drawings made at different minutes", () => {
        const first = untitledName(new Date(2026, 11, 22, 10, 31));
        const second = untitledName(new Date(2026, 11, 22, 10, 32));
        expect(first).not.toBe(second);
    });

    test("creating a drawing sends the untitled name as its title", async () => {
        const scope = globalThis as unknown as Record<string, unknown>;
        const saved = scope.fetch;
        const bodies: string[] = [];
        scope.fetch = (_url: string, init: { body: string }) => {
            bodies.push(init.body);
            return Promise.resolve({ ok: true, json: () => Promise.resolve({ id: "b1" }) });
        };
        try {
            const id = await createDrawing("/api/");
            expect(id).toBe("b1");
            const sent = JSON.parse(bodies[0]) as { title: string };
            expect(sent.title.startsWith("Untitled · ")).toBe(true);
            expect(sent.title).not.toBe("Untitled drawing");
        } finally {
            scope.fetch = saved;
        }
    });
});

describe("page module", () => {
    test("page.ts keeps no runtime imports, because the page server serves it without bundling", async () => {
        const source = await Bun.file(new URL("../extension/page.ts", import.meta.url)).text();
        const output = new Bun.Transpiler({ loader: "ts" }).transformSync(source);
        expect(output).not.toMatch(/^\s*import\s/m);
    });
});
