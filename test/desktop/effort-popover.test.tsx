import { expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { EffortPopover } from "../../clients/ui/src/models/EffortPopover.tsx";
import type { ModelControls, ModelActions } from "../../clients/ui/src/models/controls.ts";
import type { ModelEntry } from "../../clients/ui/src/models/settings.ts";

const entry: ModelEntry = {
    provider: "one", model: "fast-model", label: "Fast model", available: true, verified: true,
    hidden: false, onPareto: false, recommended: false,
    levels: [{ id: "low", label: "Low" }, { id: "high", label: "High" }], defaultLevel: "low",
};

function controls(setFast?: (on: boolean) => void): ModelControls {
    const actions: ModelActions = {
        pick: () => undefined,
        setEffort: () => undefined,
        ...(setFast === undefined ? {} : { setFast }),
        shortlist: async () => undefined,
        probe: async () => ({ ok: true }),
    };
    return {
        settings: undefined,
        choice: { provider: "one", model: "fast-model" },
        enabled: true,
        catalogBridge: {} as ModelControls["catalogBridge"],
        reloadCatalog: async () => undefined,
        actions,
    };
}

function render(model: ModelEntry, setFast?: (on: boolean) => void): string {
    return renderToStaticMarkup(createElement(EffortPopover, { controls: controls(setFast), entry: model, name: "Fast model" }));
}

test("a model that publishes a fast tier gets a labelled switch in Options", () => {
    const html = render({ ...entry, fast: true }, () => undefined);
    expect(html).toContain("Options");
    expect(html).toContain("Fast");
    expect(html).toContain("Answer sooner; think less between tool calls");
    expect(html).toContain('role="switch" aria-checked="false" aria-label="Fast"');
});

test("no Options area without a fast tier or without a way to set it", () => {
    expect(render(entry, () => undefined)).not.toContain("Options");
    expect(render({ ...entry, fast: true })).not.toContain("Options");
});
