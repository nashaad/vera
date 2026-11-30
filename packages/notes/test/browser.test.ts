import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";

const browserPath = process.env.NOTES_TEST_BROWSER;

(browserPath ? test : test.skip)("@core notes editor uses real browser layout", async () => {
    const result = await Bun.build({
        entrypoints: [join(import.meta.dir, "browser-entry.ts")],
        target: "browser",
        format: "esm",
    });
    if (!result.success || !result.outputs[0]) throw new Error(`Browser bundle failed: ${result.logs.join("\n")}`);
    const bundle = await result.outputs[0].text();
    const profile = await mkdtemp(join(tmpdir(), "notes-browser-"));
    let server: ReturnType<typeof Bun.serve> | undefined;
    let context: Awaited<ReturnType<typeof chromium.launchPersistentContext>> | undefined;
    try {
        server = Bun.serve({
            hostname: "127.0.0.1",
            port: 0,
            fetch(request) {
                if (new URL(request.url).pathname === "/bundle.js") {
                    return new Response(bundle, { headers: { "content-type": "text/javascript" } });
                }
                return new Response('<!doctype html><html><body><div id="editor"></div><script type="module" src="/bundle.js"></script></body></html>', {
                    headers: { "content-type": "text/html" },
                });
            },
        });
        context = await chromium.launchPersistentContext(profile, {
            executablePath: browserPath,
            headless: true,
        });
        const page = await context.newPage();
        await page.goto(`http://127.0.0.1:${server.port}/`);
        await page.waitForFunction(() => !!window.notesTest);

        const text = "start\n**bold** and [link](https://example.com)\nend";
        await page.evaluate(value => window.notesTest.mount(value), text);
        const editor = page.locator(".cm-content");
        await expect(page.locator(".cm-note-bold").count()).resolves.toBeGreaterThan(0);
        await expect(page.locator(".cm-note-link").count()).resolves.toBeGreaterThan(0);
        for (const word of ["bold", "link"]) {
            const start = text.indexOf(word);
            await page.evaluate(pos => window.notesTest.select(pos), start);
            await editor.focus();
            for (let offset = 1; offset <= word.length; offset++) {
                await page.keyboard.press("ArrowRight");
                expect(await page.evaluate(() => window.notesTest.selection())).toBe(start + offset);
            }
        }
        expect(await page.evaluate(() => window.notesTest.text())).toBe(text);

        await page.evaluate(() => window.notesTest.mount("top\n- [ ] task"));
        await page.evaluate(() => window.notesTest.remote([{ from: 0, to: 0, insert: "prefix " }]));
        await page.getByRole("checkbox", { name: "Toggle task" }).click();
        expect(await page.evaluate(() => window.notesTest.text())).toBe("prefix top\n- [x] task");
        expect(await page.evaluate(() => window.notesTest.changes())).toEqual(["prefix top\n- [x] task"]);

        const widgetText = "top\n```demo\noriginal\n```\n![[target]]\nend";
        await page.evaluate(value => window.notesTest.mount(value), widgetText);
        expect(await page.locator(".test-widget").textContent()).toBe("Update widget");
        expect(await page.locator(".test-embed").textContent()).toBe("Embed: target");
        await page.locator(".test-widget").click();
        expect(await page.evaluate(() => window.notesTest.text())).toContain("```demo\nupdated\n```");
        expect(await page.locator(".test-widget").textContent()).toBe("Updated widget");
        const widget = page.locator(".cm-note-block-widget").filter({ has: page.locator(".test-widget") });
        const editSource = widget.locator(".cm-note-edit-source");
        await page.mouse.move(0, 0);
        await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
        expect(await editSource.evaluate(element => getComputedStyle(element).opacity)).toBe("0");
        await widget.hover();
        expect(await editSource.evaluate(element => getComputedStyle(element).opacity)).toBe("1");
        await page.mouse.move(0, 0);
        await editSource.focus();
        expect(await editSource.evaluate(element => document.activeElement === element)).toBe(true);
        expect(await editSource.evaluate(element => getComputedStyle(element).opacity)).toBe("1");
        await page.keyboard.press("Enter");
        expect(await page.locator(".test-widget").count()).toBe(0);
        expect(await page.locator(".cm-content").textContent()).toContain("```demo");
        await page.evaluate(() => window.notesTest.select(0));
        expect(await page.locator(".test-widget").count()).toBe(1);
        const embedPosition = (await page.evaluate(() => window.notesTest.text())).indexOf("![[target]]");
        await page.evaluate(pos => window.notesTest.select(pos + 3), embedPosition);
        expect(await page.locator(".test-embed").count()).toBe(0);
        expect(await page.locator(".cm-content").textContent()).toContain("![[target]]");

        const original = "😀 first\r\nsecond\r\n";
        await page.evaluate(value => window.notesTest.mount(value), original);
        expect(await page.evaluate(() => window.notesTest.text())).toBe(original);
        const start = original.indexOf("second");
        await page.evaluate(pos => window.notesTest.remote([{ from: pos, to: pos + 6, insert: "changed" }]), start);
        expect(await page.evaluate(() => window.notesTest.text())).toBe("😀 first\r\nchanged\r\n");
        expect(await page.evaluate(() => window.notesTest.changes())).toEqual([]);

        await page.evaluate(() => window.notesTest.mount("top\n- [ ] task", true));
        expect(await page.getByRole("checkbox", { name: "Toggle task" }).isDisabled()).toBe(true);
        await editor.click();
        await page.keyboard.type("no change");
        expect(await page.evaluate(() => window.notesTest.text())).toBe("top\n- [ ] task");
        expect(await page.evaluate(() => window.notesTest.changes())).toEqual([]);

        const wiki = "intro\n[[Crow|captain]]\nend";
        await page.evaluate(value => window.notesTest.mount(value), wiki);
        expect(await page.locator(".cm-note-wiki").textContent()).toBe("captain");
        const wikiStart = wiki.indexOf("[[");
        await page.evaluate(pos => window.notesTest.select(pos), wikiStart);
        expect(await page.locator(".cm-content").textContent()).toContain("[[Crow|captain]]");
        await editor.focus();
        for (let offset = 1; offset <= "[[Crow|captain]]".length; offset++) {
            await page.keyboard.press("ArrowRight");
            expect(await page.evaluate(() => window.notesTest.selection())).toBe(wikiStart + offset);
        }
        expect(await page.evaluate(() => window.notesTest.text())).toBe(wiki);

        const quotes = "intro\n> one\n> > two\n> > > three\n> > > > four";
        await page.evaluate(value => {
            document.documentElement.style.setProperty("--notes-border", "rgb(12, 34, 56)");
            window.notesTest.mount(value);
        }, quotes);
        const quoteStyles = await page.locator(".cm-line.cm-note-quote").evaluateAll(lines => lines.map(line => {
            const style = getComputedStyle(line);
            return { color: style.borderLeftColor, fontSize: style.fontSize, image: style.backgroundImage, padding: style.paddingLeft };
        }));
        expect(quoteStyles).toHaveLength(4);
        expect(quoteStyles.map(style => (style.image.match(/linear-gradient/g) ?? []).length)).toEqual([0, 1, 2, 2]);
        expect(quoteStyles.every(style => style.color === "rgb(12, 34, 56)")).toBe(true);
        expect(quoteStyles.slice(1).every(style => style.image.includes("rgb(12, 34, 56)"))).toBe(true);
        expect(parseFloat(quoteStyles[0]!.padding)).toBeCloseTo(parseFloat(quoteStyles[0]!.fontSize) * 0.75, 2);
        expect(parseFloat(quoteStyles[1]!.padding)).toBeGreaterThan(parseFloat(quoteStyles[0]!.padding));
        expect(parseFloat(quoteStyles[2]!.padding)).toBeGreaterThan(parseFloat(quoteStyles[1]!.padding));

        const calloutTones = [
            ["note", "rgb(31, 41, 51)"],
            ["tip", "rgb(61, 71, 81)"],
            ["warning", "rgb(91, 101, 111)"],
            ["danger", "rgb(121, 131, 141)"],
            ["quote", "rgb(151, 161, 171)"],
        ] as const;
        const callouts = ["intro", ...calloutTones.flatMap(([tone]) => [
            `> [!${tone}] ${tone} title`,
            `> ${tone} body`,
            `> > ${tone} nested`,
            "",
        ])].join("\n");
        await page.evaluate(([text, tones]) => {
            for (const [tone, color] of tones) document.documentElement.style.setProperty(`--notes-callout-${tone}`, color);
            window.notesTest.mount(text);
        }, [callouts, calloutTones] as const);
        for (const [tone, color] of calloutTones) {
            const styles = await page.locator(`.cm-line.cm-note-callout-${tone}`).evaluateAll(lines => lines.map(line => {
                const style = getComputedStyle(line);
                return { color: style.borderLeftColor, padding: style.paddingLeft, quote: line.classList.contains("cm-note-quote") };
            }));
            expect(styles).toEqual([
                { color, padding: quoteStyles[0]!.padding, quote: false },
                { color, padding: quoteStyles[0]!.padding, quote: false },
                { color, padding: quoteStyles[1]!.padding, quote: true },
            ]);
        }

        const layout = "intro\n> [!warning] Reef\n> Watch\nafter quote\n\n![map](data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==)\nafter image";
        await page.evaluate(value => window.notesTest.mount(value), layout);
        await page.locator(".cm-note-image").waitFor();
        for (const [label, prefix] of [["after quote", "Q"], ["after image", "I"]] as const) {
            const target = page.locator(".cm-line").filter({ hasText: label });
            const box = await target.boundingBox();
            if (!box) throw new Error(`Missing line: ${label}`);
            await target.click({ position: { x: 1, y: box.height / 2 } });
            await page.keyboard.type(prefix);
        }
        expect(await page.evaluate(() => window.notesTest.text())).toBe(layout.replace("after quote", "Qafter quote").replace("after image", "Iafter image"));

        const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="300" height="200"></svg>').toString("base64");
        const imageText = `intro\n![map|300x500](data:image/svg+xml;base64,${svg})\nafter image`;
        await page.evaluate(value => window.notesTest.mount(value), imageText);
        const image = page.locator(".cm-note-image");
        await image.waitFor();
        await page.waitForFunction(() => document.querySelector<HTMLImageElement>(".cm-note-image")?.complete);
        const initial = await image.boundingBox();
        if (!initial) throw new Error("Image was not rendered");
        expect(initial.width).toBe(300);
        expect(initial.height).toBe(500);
        await image.hover();
        const handle = page.getByRole("button", { name: "Resize image" });
        expect(await handle.evaluate(element => getComputedStyle(element).opacity)).toBe("1");
        const grip = await handle.boundingBox();
        if (!grip) throw new Error("Resize handle was not rendered");
        await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2);
        await page.mouse.down();
        await page.mouse.move(grip.x + grip.width / 2 + 60, grip.y + grip.height / 2, { steps: 5 });
        expect(await image.evaluate(element => (element as HTMLElement).style.width)).toBe("360px");
        expect(await page.evaluate(() => window.notesTest.text())).toBe(imageText);
        await page.mouse.up();
        expect(await page.evaluate(() => window.notesTest.text())).toBe(imageText.replace("|300x500", "|360"));

        await page.evaluate(() => window.notesTest.select(0));
        await editor.focus();
        const modifier = process.platform === "darwin" ? "Meta" : "Control";
        await page.keyboard.press(`${modifier}+Z`);
        expect(await page.evaluate(() => window.notesTest.text())).toBe(imageText);
        await page.keyboard.press(`${modifier}+Shift+Z`);
        expect(await page.evaluate(() => window.notesTest.text())).toBe(imageText.replace("|300x500", "|360"));
        await handle.focus();
        await page.keyboard.press("ArrowRight");
        expect(await page.evaluate(() => window.notesTest.text())).toBe(imageText.replace("|300x500", "|370"));
        await handle.dblclick();
        expect(await page.evaluate(() => window.notesTest.text())).toBe(imageText.replace("|300x500", ""));

        const afterImage = page.locator(".cm-line").filter({ hasText: "after image" });
        const afterBox = await afterImage.boundingBox();
        if (!afterBox) throw new Error("Missing line after resized image");
        await afterImage.click({ position: { x: 1, y: afterBox.height / 2 } });
        await page.keyboard.type("I");
        expect(await page.evaluate(() => window.notesTest.text())).toBe(imageText.replace("|300x500", "").replace("after image", "Iafter image"));

        await page.evaluate(value => window.notesTest.mount(value, true), imageText);
        await page.locator(".cm-note-image").waitFor();
        expect(await page.getByRole("button", { name: "Resize image" }).count()).toBe(0);

        const oversized = imageText.replace("|300x500", "|3000x500");
        await page.evaluate(value => window.notesTest.mount(value, false, true), oversized);
        await page.locator(".cm-note-image").waitFor();
        const bounds = await page.locator(".cm-note-image").evaluate(element => ({
            image: element.getBoundingClientRect().width,
            line: element.closest(".cm-line")!.getBoundingClientRect().width,
        }));
        expect(bounds.image).toBeLessThanOrEqual(bounds.line);

        const wikiImage = "intro\n![[crow.png|300]]\nafter block";
        await page.evaluate(value => window.notesTest.mount(value, false, true), wikiImage);
        await page.locator(".cm-note-block-widget .cm-note-image").waitFor();
        const blockHandle = page.getByRole("button", { name: "Resize image" });
        await page.locator(".cm-note-image").hover();
        const blockGrip = await blockHandle.boundingBox();
        if (!blockGrip) throw new Error("Block resize handle was not rendered");
        await page.mouse.move(blockGrip.x + blockGrip.width / 2, blockGrip.y + blockGrip.height / 2);
        await page.mouse.down();
        await page.mouse.move(blockGrip.x + blockGrip.width / 2 + 50, blockGrip.y + blockGrip.height / 2, { steps: 5 });
        await page.mouse.up();
        expect(await page.evaluate(() => window.notesTest.text())).toBe(wikiImage.replace("|300", "|350"));
        const editBlock = page.getByRole("button", { name: "Edit source" });
        await editBlock.focus();
        await page.keyboard.press("Enter");
        expect(await page.locator(".cm-content").textContent()).toContain("![[crow.png|350]]");
        await page.evaluate(() => window.notesTest.select(0));
        const afterBlock = page.locator(".cm-line").filter({ hasText: "after block" });
        const blockBox = await afterBlock.boundingBox();
        if (!blockBox) throw new Error("Missing line after resized block image");
        await afterBlock.click({ position: { x: 1, y: blockBox.height / 2 } });
        await page.keyboard.type("I");
        expect(await page.evaluate(() => window.notesTest.text())).toBe(wikiImage.replace("|300", "|350").replace("after block", "Iafter block"));

        const code = "# Crow\n\n```sql\nSELECT 'sail'\n```\n\n```rust\nfn sail() {}\n```\n";
        for (const [readOnly, source] of [[false, false], [false, true], [true, false]] as const) {
            await page.evaluate(([text, readOnly, showSource]) => window.notesTest.mount(text, readOnly, false, showSource), [code, readOnly, source] as const);
            await page.locator(".cm-notes-syntax-keyword").first().waitFor();
            expect(await page.locator(".cm-notes-syntax-keyword").allTextContents()).toContain("SELECT");
            expect(await page.locator(".cm-notes-syntax-keyword").allTextContents()).toContain("fn");
            expect(await page.locator(".cm-notes-syntax-string").allTextContents()).toContain("'sail'");
            expect(await page.evaluate(() => window.notesTest.text())).toBe(code);
        }

    } finally {
        try {
            await context?.close();
        } finally {
            server?.stop(true);
            await rm(profile, { recursive: true, force: true });
        }
    }
}, 30_000);
