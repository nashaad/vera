import { describe, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Children, isValidElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { readFilePreview } from "../../clients/desktop/src/file-preview.ts";
import { setDesktopExtensions } from "../../clients/ui/src/extensions/state.ts";
import type { DesktopBridge, FilePreview as FileRead } from "../../clients/ui/src/protocol/bridge.ts";
import { changeDraftText, closeDraftTab, draftBytes, draftText, fileDraftSession, fileTabsSnapshot, openDraftTab, setDraftTabMode, startDraft } from "../../clients/ui/src/views/file-drafts.ts";
import { FilesCode, type FilesCodeProps } from "../../clients/ui/src/views/FilesCode.tsx";
import { FilePreview, PreviewBody, type FilePreviewProps } from "../../clients/ui/src/views/FilePreview.tsx";
import { markdownDraftPreview } from "../../clients/ui/src/views/markdown-draft-preview.ts";

function renderPreview(preview: FileRead | undefined, options: { readonly sessionId: string | undefined } = { sessionId: "crow" }): string {
    return renderToStaticMarkup(<PreviewBody
        markdown
        preview={preview}
        sessionId={options.sessionId}
        folder="/work"
        path="/work/readme.md"
        wordWrap
        scrollPastEnd={false}
        tabSize={4}
        changes={[]}
    />);
}

function read(text: string): FileRead {
    return { ok: true, text, size: new TextEncoder().encode(text).byteLength, cut: false };
}

function renderFile(path: string, mode: "source" | "preview", editing = false, overrides: Partial<FilePreviewProps> = {}): string {
    const props: FilePreviewProps = {
        bridge: {} as DesktopBridge,
        path,
        folder: "/work",
        sessionId: "crow",
        visible: true,
        running: false,
        mode,
        onModeChange: () => {},
        wordWrap: true,
        scrollPastEnd: false,
        tabSize: 4,
        editing,
        dirty: editing,
        overBudget: false,
        draftText: "# Unsaved draft",
        draftSize: 15,
        sourceVersion: 1,
        saving: false,
        notice: undefined,
        findRequest: 0,
        reloadVersion: 0,
        onBeginEdit: () => {},
        onSave: () => {},
        onDraftChange: () => {},
        onCleanDisk: () => {},
        onCompare: () => {},
        onDismissNotice: () => {},
        ...overrides,
    };
    return renderToStaticMarkup(<FilePreview {...props} />);
}

describe("Markdown file preview", () => {
    test("offers a built-in per-tab switch even while editing", () => {
        setDesktopExtensions([]);
        const source = renderFile("/work/readme.MD", "source");
        expect(source).toContain('aria-pressed="true">Source</button>');
        expect(source).toContain('aria-pressed="false">Preview</button>');
        const preview = renderFile("/work/readme.MD", "preview");
        expect(preview).toContain('aria-label="File view"');
        expect(preview).toContain('aria-pressed="true">Preview</button>');
        expect(preview).not.toContain('aria-label="Reload"');
        expect(preview).not.toContain("<iframe");
        const editing = renderFile("/work/readme.md", "preview", true);
        expect(editing).toContain('aria-pressed="true">Preview</button>');
        expect(editing).toContain("Unsaved changes");
        expect(editing).toContain("<h1>Unsaved draft</h1>");
        expect(editing).not.toContain("Reading");
        expect(editing).toMatch(/<div class="file-edit-tools">.*aria-label="File view".*Unsaved changes.*Save/s);
        expect(renderFile("/work/readme.txt", "source")).not.toContain('aria-label="File view"');
    });

    test("@core New Chat offers Markdown Preview without edit controls or a session", async () => {
        const folder = await mkdtemp(join(tmpdir(), "vera-md-new-chat-"));
        const path = join(folder, "map.md");
        const draft = fileDraftSession(`new-chat-markdown-${Math.random()}`, undefined, folder);
        try {
            await writeFile(path, "# Crow's map\n\nA hidden cove.\n");
            openDraftTab(draft, path);
            expect(fileTabsSnapshot(draft).tabs[0]?.mode).toBe("source");
            const source = renderFile(path, "source", false, { folder, sessionId: undefined });
            expect(source).toContain('aria-pressed="true">Source</button>');
            expect(source).toContain('aria-pressed="false">Preview</button>');
            expect(source).not.toContain(">Edit</button>");
            expect(source).not.toContain(">Save</button>");

            setDraftTabMode(draft, path, "preview");
            expect(fileTabsSnapshot(draft).tabs[0]?.mode).toBe("preview");
            const preview = renderFile(path, "preview", false, { folder, sessionId: undefined });
            expect(preview).toContain('aria-pressed="true">Preview</button>');
            expect(preview).not.toContain(">Edit</button>");
            expect(preview).not.toContain(">Save</button>");
            expect(preview).not.toContain("<iframe");

            const body = renderPreview(await readFilePreview(path), { sessionId: undefined });
            expect(body).toContain("<h1>Crow&#x27;s map</h1>");
            expect(body).toContain("A hidden cove.");
            expect(body).not.toContain(">Previous</button>");
            expect(body).not.toContain(">Next</button>");
        } finally {
            closeDraftTab(draft, path);
            await rm(folder, { recursive: true, force: true });
        }
    });

    test("renders the latest unsaved draft in Preview", () => {
        const path = "/work/readme.md";
        const session = fileDraftSession(`preview-${Math.random()}`, "crow", "/work");
        openDraftTab(session, path);
        expect(startDraft(session, path, { ok: true, text: "# Disk", revision: "a".repeat(64), size: 6, lines: 1, bom: false, eol: "\n" })).toBe(true);
        changeDraftText(session, path, "# First change");
        changeDraftText(session, path, "# Latest 🦜");
        setDraftTabMode(session, path, "preview");
        const html = renderFile(path, "preview", true, { draftText: draftText(session, path)!, draftSize: draftBytes(session, path)! });
        expect(html).toContain("<h1>Latest 🦜</h1>");
        expect(html).not.toContain("<h1>Disk</h1>");
        setDraftTabMode(session, path, "source");
        expect(draftText(session, path)).toBe("# Latest 🦜");
        closeDraftTab(session, path);
    });

    test("keeps extension previews separate from built-in Markdown", () => {
        setDesktopExtensions([{
            id: "preview",
            version: "1",
            themes: [],
            hasMain: false,
            hasCommands: false,
            hasUnavailableContributions: false,
            commands: [],
            menus: { appearance: [], theme: [], browser: [] },
            filePreviews: ["md", "html"],
            included: true,
            enabled: true,
        }]);
        try {
            expect(renderFile("/work/page.html", "source")).toContain('aria-label="File view"');
            const markdown = renderFile("/work/page.md", "preview");
            expect(markdown).toContain('aria-pressed="true">Preview</button>');
            expect(markdown).not.toContain('aria-label="Reload"');
            expect(markdown).not.toContain("<iframe");
        } finally {
            setDesktopExtensions([]);
        }
    });
    test("renders document headings and Markdown blocks", () => {
        const html = renderPreview(read([
            "# Captain's log",
            "",
            "## Heading two",
            "",
            "### Heading three",
            "",
            "Paragraph with **bold**, *emphasis*, `code` and [link](https://example.test/).",
            "",
            "- one",
            "- two",
            "",
            "> a quotation",
            "",
            "| Port | Course |",
            "| --- | --- |",
            "| Cove | North |",
            "",
            "```text",
            "safe code",
            "```",
        ].join("\n")));
        expect(html).toContain("<h1>Captain&#x27;s log</h1>");
        expect(html).toContain("<h2>Heading two</h2>");
        expect(html).toContain("<h3>Heading three</h3>");
        expect(html).toContain("<strong>bold</strong>");
        expect(html).toContain("<em>emphasis</em>");
        expect(html).toContain("<code>code</code>");
        expect(html).toContain('href="https://example.test/"');
        expect(html).toContain("<ul>");
        expect(html).toContain("<blockquote>");
        expect(html).toContain("<table>");
        expect(html).toContain("safe code");
    });

    test("@core a complex bounded preview renders the complete document", () => {
        const items = Array.from({ length: 6_000 }, (_, index) => `- map-${index}\n`).join("");
        const code = `${"const crow = 1;\n".repeat(1_500)}const last_crow = 2;`;
        const html = renderPreview(read(`# Map\n\n${items}\n\`\`\`js\n${code}\n\`\`\``));
        expect((html.match(/<li>/g) ?? [])).toHaveLength(6_000);
        expect(html).toContain("map-0");
        expect(html).toContain("map-5999");
        expect((html.match(/class="code-card"/g) ?? [])).toHaveLength(1);
        expect(html).toContain("const last_crow = 2;");
        expect(html).not.toContain('aria-label="Markdown preview parts"');
        expect(html).not.toContain(">Previous</button>");
        expect(html).not.toContain(">Next</button>");
    });

    test("escapes HTML and does not load images or frames", () => {
        const html = renderPreview(read([
            "<script>alert(1)</script>",
            "",
            "<img src=https://example.test/track onerror=alert(1)>",
            "",
            "![local image](./private.png) ![remote image](https://example.test/track)",
        ].join("\n")));
        expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
        expect(html).toContain("&lt;img");
        expect(html).toContain('aria-disabled="true"');
        expect(html).not.toContain("<script");
        expect(html).not.toContain("<img");
        expect(html).not.toContain("<iframe");
        expect(html).not.toContain('src="');
    });

    test("shows loading, read errors and empty files", () => {
        expect(renderPreview(undefined)).toContain("Reading");
        expect(renderPreview({ ok: false, reason: "Not a text file" })).toContain("Not a text file");
        expect(renderPreview(read(""))).toContain("Empty file");
    });

    test("@core a large draft is cut before rendering and keeps the truncation notice", () => {
        const text = `# Draft\n${"x".repeat(2 * 1024 * 1024)}\nHIDDEN`;
        const html = renderFile("/work/readme.md", "preview", true, { draftText: text, draftSize: new TextEncoder().encode(text).byteLength });
        expect(html).toContain("Showing the first 256 KB of 2.0 MB.");
        expect(html).toContain("<h1>Draft</h1>");
        expect(html).not.toContain("HIDDEN");
        expect(html).not.toContain("x".repeat(100));
    });

    test("a long draft renders through the bounded cutoff", () => {
        const text = Array.from({ length: 6_000 }, (_, index) => `- map-${index.toString().padStart(4, "0")} ${"x".repeat(42)}\n`).join("");
        const size = new TextEncoder().encode(text).byteLength;
        const bounded = markdownDraftPreview(text, size);
        if (!bounded.ok) throw new Error(bounded.reason);
        expect(bounded.cut).toBe(true);
        const lastVisible = bounded.text.trimEnd().split("\n").at(-1)!.slice(2);
        const html = renderFile("/work/readme.md", "preview", true, { draftText: text, draftSize: size });
        expect(html).toContain("Showing the first 256 KB of ");
        expect(html).toContain("map-0000");
        expect(html).toContain(lastVisible);
        expect(html).not.toContain("map-5999");
        expect(html).not.toContain('aria-label="Markdown preview parts"');
    });

    test("Source receives the complete bounded text", () => {
        const text = "- map\n".repeat(5_000);
        const body = PreviewBody({
            markdown: false,
            preview: read(text),
            sessionId: "crow",
            folder: "/work",
            path: "/work/readme.md",
            wordWrap: true,
            scrollPastEnd: false,
            tabSize: 4,
            changes: [],
        });
        const code = Children.toArray(body.props.children).find((child) => isValidElement(child) && child.type === FilesCode) as ReactElement<FilesCodeProps> | undefined;
        expect(code?.props.contents).toBe(text);
    });

    test("keeps the existing truncation notice above the rendered excerpt", () => {
        const html = renderPreview({ ok: true, text: "# Excerpt", size: 512 * 1024, cut: true });
        expect(html).toContain("Showing the first 256 KB of 512 KB.");
        expect(html).toContain("<h1>Excerpt</h1>");
        expect(html.indexOf("Showing the first")).toBeLessThan(html.indexOf("<h1>"));
    });
});
