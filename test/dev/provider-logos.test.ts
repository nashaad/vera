import { expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { buildProviderLogos, renderProviderLogoFiles } from "../../dev/provider-logos.ts";
import { convertProviderLogo, LOGO_MAX_BYTES } from "../../dev/provider-logo-svg.ts";

const DEFAULT = `<svg viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg"><path d="M0 0L24 24" stroke="currentColor"/></svg>`;
const PLAIN = `<?xml version="1.0"?>\n<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40" viewBox="0 0 40 40">\n  <title>Plain</title>\n  <g transform="translate(1 1)"><path d="M1 1H9V9Z" fill="#000000"/><circle cx="4" cy="4" r="2" fill="none" stroke="currentColor" stroke-width="1.5"/></g>\n</svg>\n`;

function rejection(source: string): string | undefined {
    const result = convertProviderLogo(source, DEFAULT);
    return result.ok ? undefined : result.reason;
}

test("@core a plain logo is accepted with its viewBox, root fill and shape tree", () => {
    const result = convertProviderLogo(PLAIN, DEFAULT);
    expect(result).toEqual({
        ok: true,
        logo: {
            viewBox: "0 0 40 40",
            shapes: [["g", { transform: "translate(1 1)" }, [
                ["path", { d: "M1 1H9V9Z", fill: "currentColor" }],
                ["circle", { cx: "4", cy: "4", r: "2", fill: "none", stroke: "currentColor", "stroke-width": "1.5" }],
            ]]],
        },
    });
});

test("@core black, #000 and #000000 become currentColor, and a root fill follows the same rule", () => {
    const source = `<svg viewBox="0 0 2 2" fill="#000"><path d="M0 0H1V1Z" fill="black"/><path d="M1 1H2V2Z" stroke="#000000"/></svg>`;
    const result = convertProviderLogo(source, DEFAULT);
    expect(result.ok && result.logo.fill).toBe("currentColor");
    expect(result.ok && result.logo.shapes).toEqual([
        ["path", { d: "M0 0H1V1Z", fill: "currentColor" }],
        ["path", { d: "M1 1H2V2Z", stroke: "currentColor" }],
    ]);
});

test("@core a colour other than black, none or currentColor rejects the logo", () => {
    expect(rejection(`<svg viewBox="0 0 2 2"><path d="M0 0H1V1Z" fill="#fff"/></svg>`)).toBe("colour");
});

test("@core script, text and style elements reject the logo", () => {
    expect(rejection(`<svg viewBox="0 0 2 2"><script>alert(1)</script></svg>`)).toBe("tag");
    expect(rejection(`<svg viewBox="0 0 2 2"><g>hello</g></svg>`)).toBe("text");
    expect(rejection(`<svg viewBox="0 0 2 2"><style>path{fill:red}</style><path d="M0 0"/></svg>`)).toBe("tag");
});

test("@core an href or a style attribute rejects the logo", () => {
    expect(rejection(`<svg viewBox="0 0 2 2"><path d="M0 0" href="#x"/></svg>`)).toBe("attribute");
    expect(rejection(`<svg viewBox="0 0 2 2"><path d="M0 0" style="fill:red"/></svg>`)).toBe("attribute");
    expect(rejection(`<svg viewBox="0 0 2 2"><path d="M0 0" onclick="x()"/></svg>`)).toBe("attribute");
});

test("@core a url() reference rejects the logo", () => {
    expect(rejection(`<svg viewBox="0 0 2 2"><path d="M0 0" fill="url(#a)"/></svg>`)).toBe("url");
});

test("@core an unknown tag rejects the logo", () => {
    expect(rejection(`<svg viewBox="0 0 2 2"><image width="2" height="2"/></svg>`)).toBe("tag");
});

test("@core a logo over the size limit is rejected before parsing", () => {
    const padding = "x".repeat(LOGO_MAX_BYTES);
    expect(rejection(`<svg viewBox="0 0 2 2"><path d="M0 0"/><!--${padding}--></svg>`)).toBe("over-size");
});

test("@core the default picture is rejected", () => {
    expect(rejection(DEFAULT)).toBe("default-picture");
});

test("@core a logo with no viewBox is rejected", () => {
    expect(rejection(`<svg><path d="M0 0"/></svg>`)).toBe("no-viewbox");
});

test("@core a folder build accepts plain logos, counts each rejection reason and writes one file per logo", () => {
    const folder = mkdtempSync(join(tmpdir(), "provider-logos-"));
    try {
        writeFileSync(join(folder, "zz-unknown-default.svg"), DEFAULT);
        writeFileSync(join(folder, "zeta.svg"), PLAIN);
        writeFileSync(join(folder, "alpha.svg"), PLAIN);
        writeFileSync(join(folder, "bad.svg"), `<svg viewBox="0 0 2 2"><script/></svg>`);
        writeFileSync(join(folder, "unknown.svg"), DEFAULT);
        const build = buildProviderLogos(folder);
        expect(Object.keys(build.logos)).toEqual(["alpha", "zeta"]);
        expect(build.rejected).toEqual({ tag: ["bad"], "default-picture": ["unknown", "zz-unknown-default"] });
        const files = renderProviderLogoFiles(build.logos);
        expect([...files.keys()]).toEqual(["alpha.json", "zeta.json", "index.ts"]);
        expect(JSON.parse(files.get("alpha.json") ?? "")).toEqual(build.logos.alpha);
        expect(files.get("index.ts")).toContain('"alpha": () => import("./alpha.json"),\n    "zeta": () => import("./zeta.json"),');
    } finally {
        rmSync(folder, { recursive: true, force: true });
    }
});

test("@core an id is dropped, and opacity and clip-rule are kept", () => {
    const result = convertProviderLogo(`<svg viewBox="0 0 2 2"><path id="a" d="M0 0H1V1Z" opacity=".5" clip-rule="evenodd"/></svg>`, DEFAULT);
    expect(result.ok && result.logo.shapes).toEqual([["path", { d: "M0 0H1V1Z", opacity: ".5", "clip-rule": "evenodd" }]]);
});

test("@core an id that is not a plain file name is refused", () => {
    const logo = { viewBox: "0 0 1 1", shapes: [["path", { d: "M0 0" }]] } as const;
    expect(() => renderProviderLogoFiles({ "../x": logo })).toThrow("not a safe file name");
});
