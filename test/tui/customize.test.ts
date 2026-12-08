import { expect, test } from "bun:test";
import { createTestRenderer } from "@opentui/core/testing";
import { createTuiSettingsPickerView, handleTuiSettingsPickerKey, startTuiExtensionPicker } from "../../clients/tui/settings-picker.ts";
import type { TuiExtensionPickerState } from "../../clients/tui/settings-picker-types.ts";
import { createTuiDiagnosticsDialogView } from "../../clients/tui/diagnostics-dialog.ts";
import { registerSourceBrowser } from "../../src/core-extensions/customize/view.ts";
import type { CustomizationSource } from "../../src/customize/types.ts";
import type { VeraClientExtensionApi, VeraClientPickerRequest } from "../../src/sdk/extensions.ts";
import { waitForRender } from "./render-wait.ts";

test("repo scope appears in a source preview and can be searched", async () => {
    const source: CustomizationSource = {
        id: "skill:plunder", category: "skills", name: "plunder", scope: "project",
        description: "count the hoard", path: "/harbor/.vera/skills/plunder/SKILL.md",
        content: "", editable: true, contextIds: [],
    };
    let count = 0;
    let request: VeraClientPickerRequest | undefined;
    let document: { title: string; markdown: string; footerText?: string } | undefined;
    const api = {
        conversation: { onChanged() {} },
        context: { async sources() { return { sources: [source], warnings: [] }; }, current() { return {}; } },
        ui: {
            async requestPicker(next: VeraClientPickerRequest) {
                count += 1;
                if (count === 1) return { outcome: "selected", rowId: "skills", actionId: "open" };
                if (count === 2) {
                    request = next;
                    return { outcome: "selected", rowId: "source-0", actionId: "preview" };
                }
                return { outcome: "cancelled" };
            },
        },
        experimentalTui: {
            openDocument(next: { title: string; markdown: string; footerText?: string; onClose(): void }) {
                document = next;
                next.onClose();
            },
        },
    } as unknown as VeraClientExtensionApi;
    expect(await registerSourceBrowser(api).open(new AbortController().signal)).toBe("closed");
    expect(request?.rows[0]?.description).toStartWith("repo ");
    expect(document?.markdown).toStartWith("Scope: repo\n");

    const setup = await createTestRenderer({ width: 80, height: 30 });
    const picker = createTuiSettingsPickerView(setup.renderer);
    const preview = createTuiDiagnosticsDialogView(setup.renderer, { skipFirstLine: false });
    setup.renderer.root.add(picker.surface);
    setup.renderer.root.add(preview.box);
    try {
        let state = startTuiExtensionPicker(request!.title, request!.rows, undefined, [
            { id: "preview", label: "preview", key: "enter" },
        ], undefined, true);
        picker.surface.visible = true;
        picker.update(state);
        picker.focus();
        for (const name of "repo") {
            state = picker.handleExtensionEditorKey(state, { name, sequence: name }).state!;
            picker.update(state);
            picker.focus();
        }
        expect(state.options.map((row) => row.value)).toEqual(["source-0"]);
        expect(handleTuiSettingsPickerKey(state, { name: "enter" }).selection?.rowId).toBe("source-0");
        picker.surface.visible = false;
        preview.box.visible = true;
        preview.update({ text: document!.markdown, title: document!.title, footerText: document!.footerText });
        await waitForRender(setup, () => setup.captureCharFrame().includes("Scope: repo"));
        const frame = setup.captureCharFrame();
        expect(frame).toContain("Scope: repo");
        expect(frame).not.toContain("Scope: project");
    } finally { setup.renderer.destroy(); }
});

test("the shared picker searches sources and keeps arrows owned by their section", async () => {
    const setup = await createTestRenderer({ width: 100, height: 30 });
    const view = createTuiSettingsPickerView(setup.renderer);
    setup.renderer.root.add(view.surface);
    view.surface.visible = true;
    let state: TuiExtensionPickerState = startTuiExtensionPicker("Plugins › Agents", [
        { id: "default", label: "default", description: "all tools" },
        { id: "explorer", label: "explorer", description: "Read sources" },
    ], undefined, [{ id: "preview", label: "preview", key: "enter" }], undefined, true);
    function paint(): void { view.update(state); view.focus(); }
    try {
        paint();
        for (const name of "expl") {
            state = view.handleExtensionEditorKey(state, { name, sequence: name }).state!;
            paint();
        }
        expect(state.query).toBe("expl");
        expect(state.options.map((row) => row.value)).toEqual(["explorer"]);
        expect(state.searchFocused).toBe(true);
        state = handleTuiSettingsPickerKey(state, { name: "down" }).state!;
        expect(state.searchFocused).toBe(false);
        expect(state.selectedIndex).toBe(0);
        state = handleTuiSettingsPickerKey(state, { name: "down" }).state!;
        expect(state.selectedIndex).toBe(0);
        expect(handleTuiSettingsPickerKey(state, { name: "enter" }).selection?.rowId).toBe("explorer");
        paint(); await setup.flush();
        expect(setup.captureCharFrame()).toContain("Plugins › Agents");
        expect(setup.captureCharFrame()).toContain("explorer");
        expect(handleTuiSettingsPickerKey(state, { name: "escape" }).state).toBeUndefined();
    } finally { setup.renderer.destroy(); }
});
