import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { chooseInstall, pickerOptions, resolveSource, type ChooserDialogOptions, type ChooserWiring } from "../../clients/desktop/src/plugins/install-choose.ts";
import type { ExtensionPreviewResult } from "../../clients/ui/src/protocol/extensions.ts";
import type { PluginInstallPreviewResult } from "../../clients/ui/src/protocol/bridge.ts";

let roots: string[] = [];

afterEach(() => {
    for (const root of roots) rmSync(root, { recursive: true, force: true });
    roots = [];
});

function scratch(): string {
    const root = mkdtempSync(join(tmpdir(), "vera-chooser-"));
    roots.push(root);
    return root;
}

function wiring(overrides: Partial<ChooserWiring> & { picked?: string[]; canceled?: boolean }) {
    const asked: ChooserDialogOptions[] = [];
    const previewed: string[] = [];
    const folderAnswer: PluginInstallPreviewResult = { ok: true, token: "t", preview: {} as never };
    const fileAnswer: ExtensionPreviewResult = { ok: true, token: "e", preview: {} as never } as ExtensionPreviewResult;
    const value: ChooserWiring = {
        platform: "darwin",
        pick: async (options) => {
            asked.push(options);
            return { canceled: overrides.canceled ?? false, filePaths: overrides.picked ?? [] };
        },
        previewFolder: async (source) => {
            previewed.push(`folder:${source}`);
            return folderAnswer;
        },
        previewFile: async (path) => {
            previewed.push(`file:${path}`);
            return fileAnswer;
        },
        ...overrides,
    };
    return { value, asked, previewed };
}

test("the folder choice previews the picked folder as a plugin", async () => {
    const folder = scratch();
    const { value, asked, previewed } = wiring({ platform: "darwin", picked: [folder] });

    const answer = await chooseInstall("folder", value);

    expect(asked).toEqual([{ properties: ["openDirectory", "createDirectory"] }]);
    expect(previewed).toEqual([`folder:${folder}`]);
    expect(answer).toMatchObject({ kind: "plugin", ok: true, token: "t" });
});

test("the file choice previews the picked package as an extension", async () => {
    const package_ = join(scratch(), "theme.tgz");
    writeFileSync(package_, "");
    const { value, previewed } = wiring({ picked: [package_] });

    const answer = await chooseInstall("file", value);

    expect(previewed).toEqual([`file:${package_}`]);
    expect(answer).toMatchObject({ kind: "extension", ok: true, token: "e" });
});

test("a cancelled picker answers cancelled and previews nothing", async () => {
    const { value, previewed } = wiring({ canceled: true, picked: [] });

    expect(await chooseInstall("any", value)).toEqual({ kind: "cancelled" });
    expect(previewed).toEqual([]);
});

test("a picker with no path answers cancelled", async () => {
    const { value, previewed } = wiring({ canceled: false, picked: [] });

    expect(await chooseInstall("folder", value)).toEqual({ kind: "cancelled" });
    expect(previewed).toEqual([]);
});

test("any on macOS previews a picked folder as a plugin", async () => {
    const folder = scratch();
    const { value, asked, previewed } = wiring({ platform: "darwin", picked: [folder] });

    const answer = await chooseInstall("any", value);

    expect(asked[0]?.properties).toEqual(["openFile", "openDirectory"]);
    expect(previewed).toEqual([`folder:${folder}`]);
    expect(answer.kind).toBe("plugin");
});

test("any on macOS previews a picked package file as an extension", async () => {
    const package_ = join(scratch(), "pack.gz");
    writeFileSync(package_, "");
    const { value, previewed } = wiring({ platform: "darwin", picked: [package_] });

    const answer = await chooseInstall("any", value);

    expect(previewed).toEqual([`file:${package_}`]);
    expect(answer.kind).toBe("extension");
});

test("any off macOS is a folder picker", async () => {
    const { value, asked } = wiring({ platform: "linux", picked: [] });

    await chooseInstall("any", value);

    expect(resolveSource("any", "linux")).toBe("folder");
    expect(asked[0]?.properties).toEqual(["openDirectory", "createDirectory"]);
});

test("file picker filters to tgz and gz packages", () => {
    expect(pickerOptions("file").filters).toEqual([{ name: "Desktop extension packages", extensions: ["tgz", "gz"] }]);
});

test("an unknown source is refused with the plain message and no picker opens", async () => {
    const { value, asked } = wiring({});

    const answer = await chooseInstall("everything", value);

    expect(answer).toEqual({ kind: "plugin", ok: false, reason: "That window cannot install plugins." });
    expect(asked).toEqual([]);
});

test("a folder path that no longer exists is read as a package file", async () => {
    const missing = join(scratch(), "gone.tgz");
    const { value, previewed } = wiring({ platform: "darwin", picked: [missing] });

    const answer = await chooseInstall("any", value);

    expect(previewed).toEqual([`file:${missing}`]);
    expect(answer.kind).toBe("extension");
});
