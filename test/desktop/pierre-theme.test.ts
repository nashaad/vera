import { expect, test } from "bun:test";

const CANVAS_TOKENS = [
    "--vera-syntax-comment",
    "--vera-syntax-string",
    "--vera-syntax-number",
    "--vera-syntax-keyword",
    "--vera-syntax-function",
    "--vera-syntax-type",
    "--vera-syntax-property",
    "--vera-syntax-tag",
    "--vera-text-muted",
] as const;

const view = {
    colorScheme: "dark",
    values: new Map<string, string>(),
    getPropertyValue(name: string): string {
        return this.values.get(name) ?? "";
    },
};

function palette(scheme: "light" | "dark", index: number): void {
    view.colorScheme = scheme;
    view.values.set("--vera-text", scheme === "light" ? "#1a1916" : "#e6e6e6");
    view.values.set("--vera-surface-code", scheme === "light" ? "#f7f5ef" : "#0b0c10");
    const marker = (index + 1).toString(16).padStart(2, "0");
    for (const token of CANVAS_TOKENS) view.values.set(token, `#${marker}0000`);
}

test("@core edit themes reuse registered palettes and fall back at the cap", async () => {
    const globals = globalThis as unknown as { document?: unknown; getComputedStyle?: unknown };
    const previousDocument = globals.document;
    const previousGetComputedStyle = globals.getComputedStyle;
    Object.assign(globals, {
        document: { documentElement: {} },
        getComputedStyle: () => view,
    });
    try {
        const { currentEditTheme } = await import("../../clients/ui/src/session/diff/pierreTheme.ts");

        palette("dark", 0);
        const dark = currentEditTheme().name;
        palette("light", 0);
        const light = currentEditTheme().name;
        expect(dark).not.toBe(light);
        palette("dark", 0);
        expect(currentEditTheme().name).toBe(dark);
        palette("light", 0);
        expect(currentEditTheme().name).toBe(light);

        for (let index = 1; index < 23; index += 1) {
            palette("dark", index);
            expect(currentEditTheme().name).not.toBe("vera-diff-edit-fallback-dark");
        }
        palette("dark", 23);
        expect(currentEditTheme()).toEqual({ name: "vera-diff-edit-fallback-dark", type: "dark" });
        palette("dark", 24);
        expect(currentEditTheme().name).toBe("vera-diff-edit-fallback-dark");
        palette("light", 1);
        expect(currentEditTheme()).toEqual({ name: "vera-diff-edit-fallback-light", type: "light" });
    } finally {
        if (previousDocument === undefined) delete globals.document;
        else globals.document = previousDocument;
        if (previousGetComputedStyle === undefined) delete globals.getComputedStyle;
        else globals.getComputedStyle = previousGetComputedStyle;
    }
});
