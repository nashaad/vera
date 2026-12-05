import { BoxRenderable, TextRenderable, type RenderContext } from "@opentui/core";

import type { BootCheck } from "../../src/host/boot.ts";
import { TUI_MUTED, TUI_NOTICE } from "./state.ts";

export interface TuiConfigWarning {
    readonly detail: string;
    readonly count: number;
}

export function collectTuiConfigWarning(
    current: TuiConfigWarning | undefined,
    check: BootCheck,
): TuiConfigWarning | undefined {
    if (check.label !== "Config" || check.status !== "warn" || check.detail === undefined) return current;
    return current === undefined
        ? { detail: check.detail.slice(0, 512), count: 1 }
        : { ...current, count: current.count + 1 };
}

export function createTuiConfigWarning(
    renderer: RenderContext,
    warning: TuiConfigWarning,
): BoxRenderable {
    const box = new BoxRenderable(renderer, {
        id: "config-warning",
        width: "100%",
        height: "auto",
        flexDirection: "column",
        flexShrink: 0,
        paddingLeft: 2,
        paddingRight: 2,
        marginBottom: 1,
    });
    box.add(new TextRenderable(renderer, {
        id: "config-warning-detail",
        width: "100%",
        height: "auto",
        maxHeight: 2,
        flexShrink: 0,
        wrapMode: "word",
        fg: TUI_NOTICE,
        content: `Config: ${warning.detail}`,
    }));
    const additional = warning.count > 1 ? `${warning.count - 1} more. ` : "";
    box.add(new TextRenderable(renderer, {
        id: "config-warning-hint",
        width: "100%",
        height: 1,
        wrapMode: "none",
        fg: TUI_MUTED,
        content: `${additional}See vera doctor --config`,
    }));
    return box;
}
