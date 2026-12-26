import { afterEach, expect, test } from "bun:test";

import { fake, openRow, record, render, Shell, text, clearToasts } from "./plugin-harness.tsx";

afterEach(clearToasts);

const host = (contents?: Record<string, string>) => fake({
    states: { "tern-pack": record({ name: "tern-pack", from_catalog: false, enabled: true, sign_in_servers: [] }) },
    installed: ["tern-pack"],
    ...(contents === undefined ? {} : { contents }),
});

test("a plugin sheet names what it includes and leaves out State and Parts", async () => {
    await render(<Shell />, host({ "tern-pack": "1 skill, 1 connection" }), async (body) => {
        await openRow(body, "tern-pack");
        const facts = body.querySelector(".plugin-facts");
        expect(text(facts)).toContain("Includes");
        expect(text(facts)).toContain("1 skill, 1 connection");
        expect(text(facts)).not.toContain("State");
        expect(text(facts)).not.toContain("Parts");
        expect(text(facts)).not.toContain("skills:1");
    });
});

test("the Includes row is left out when the plugin holds nothing counted", async () => {
    await render(<Shell />, host({ "tern-pack": "" }), async (body) => {
        await openRow(body, "tern-pack");
        expect(text(body.querySelector(".plugin-facts"))).not.toContain("Includes");
    });
});

test("the sheet title and contents use the readable name", async () => {
    await render(<Shell />, host(), async (body) => {
        await openRow(body, "tern-pack");
        expect(text(body.querySelector(".session-sheet-title"))).toBe("Tern Pack");
    });
});

test("empty Skills and Agents headings do not show", async () => {
    await render(<Shell />, host(), async (body) => {
        await openRow(body, "tern-pack");
        const contents = body.querySelector("[data-plugin-contents]");
        expect(contents?.querySelector("h3")).toBeNull();
        expect(text(contents)).not.toContain("None loaded.");
    });
});
