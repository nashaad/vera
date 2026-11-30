import { expect, test } from "bun:test";

test("@core idle Notes host and page activation defer editor languages", () => {
    const script = `
        import { plugin } from "bun";
        const loads = [];
        plugin({ name: "notes-language-probe", setup(build) {
            build.onLoad({ filter: /(?:code-languages|code-highlighting)\\.ts$|@codemirror(?:\\+|\\/)lang-|@codemirror(?:\\+|\\/)legacy-modes|@lezer(?:\\+|\\/)highlight/ }, async (args) => {
                loads.push(args.path);
                return { contents: await Bun.file(args.path).text(), loader: args.path.endsWith(".ts") ? "ts" : "js" };
            });
        }});
        await import("./clients/host/main.ts");
        const notes = await import("./extensions/notes/extension.ts");
        const source = await import("./extensions/notes-source/extension.ts");
        const notesPage = await import("./extensions/notes/page-server.ts");
        const sourcePage = await import("./extensions/notes-source/page-server.ts");
        const disposers = [];
        notes.activate({ requests: { handle() {} }, onDispose(fn) { disposers.push(fn); } });
        source.activate();
        const page = { route() {} };
        disposers.push(notesPage.activatePage(page), sourcePage.activatePage(page));
        const idleLoads = [...loads];
        await import("./packages/notes/src/code-languages.ts");
        const activatedLoads = [...loads];
        for (const dispose of disposers) await dispose();
        console.log(JSON.stringify({ idleLoads, activatedLoads }));
    `;
    const child = Bun.spawnSync([process.execPath, "-e", script], { cwd: process.cwd() });
    expect(child.stderr.toString()).toBe("");
    expect(child.exitCode).toBe(0);
    const result = JSON.parse(child.stdout.toString()) as { idleLoads: string[]; activatedLoads: string[] };
    expect(result.idleLoads).toEqual([]);
    expect(result.activatedLoads.some(path => path.endsWith("/packages/notes/src/code-languages.ts"))).toBe(true);
    expect(result.activatedLoads.some(path => path.includes("@codemirror"))).toBe(true);
});
