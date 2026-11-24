import { expect, test } from "bun:test";
import { BoxRenderable, fg, parseColor, StyledText, TextRenderable } from "@opentui/core";
import { createTestRenderer } from "@opentui/core/testing";

import { renderTuiActivityBar } from "../../clients/tui/activity-bar.ts";
import { setTextContent } from "../../clients/tui/text-content.ts";

import {
    renderTuiActivityAnimation,
    tuiShimmerChunks,
    renderTuiActivityPulse,
    renderTuiSpokes,
    renderTuiWorkingAnimation,
    transcriptShimmerFrame,
    workingShimmerFrame,
} from "../../clients/tui/activity-pulse.ts";

const colors = {
    active: "#7AA2F7",
    trail: "#B8B6D9",
    inactive: "#5C6370",
    text: "#7AA2F7",
};

test("transcript shimmer advances every 40ms independently of footer settings", () => {
    expect(transcriptShimmerFrame(0)).toBe(0);
    expect(transcriptShimmerFrame(39)).toBe(0);
    expect(transcriptShimmerFrame(40)).toBe(1);
    expect(transcriptShimmerFrame(160)).toBe(4);
});

const shimmerColors = {
    ...colors,
    trail: "#24283B",
};

test("the Working shimmer steps evenly at the status rate without retuning the picker", () => {
    const message = "Working · 13m · esc stop";
    const working = (nowMs: number) => renderTuiWorkingAnimation(
        "shimmer", workingShimmerFrame(nowMs), message, shimmerColors,
    );
    const shades = (styled: StyledText) => styled.chunks.map((chunk) => String(chunk.fg));
    expect([0, 250, 500, 750, 1_000, 1_250].map(workingShimmerFrame))
        .toEqual([0, 3, 6, 9, 12, 15]);
    const samples = [0, 250, 500, 750, 1_000].map((nowMs) => shades(working(nowMs)));
    expect(new Set(samples.map((sample) => JSON.stringify(sample))).size).toBe(5);
    expect(shades(working(1_250))).toEqual(samples[0]!);
    expect(shades(working(500))).toEqual(shades(renderTuiActivityAnimation(
        "shimmer", 12, message, shimmerColors,
    )));
    expect(plainText(working(250))).toBe(message);

    const epoch = 1_785_000_000_000;
    expect(shades(working(epoch + 500))).toEqual(shades(working(500)));
    expect(transcriptShimmerFrame(250)).toBe(6);
    expect(shades(renderTuiActivityAnimation("shimmer", 15, message, shimmerColors)))
        .not.toEqual(shades(renderTuiActivityAnimation("shimmer", 0, message, shimmerColors)));

    const still = (nowMs: number) => renderTuiWorkingAnimation(
        "off", workingShimmerFrame(nowMs), message, shimmerColors,
    );
    expect(still(0)).toEqual(still(epoch + 500));
    expect(plainText(still(0))).toBe(message);
});

test("Working and the thinking strip retain their rendered widths and colors", async () => {
    const setup = await createTestRenderer({ width: 80, height: 4 });
    const box = new BoxRenderable(setup.renderer, { width: 80, height: 2, flexDirection: "column" });
    const working = new TextRenderable(setup.renderer, { content: "", width: 80, height: 1 });
    const bar = new TextRenderable(setup.renderer, { content: "", width: 6, height: 1 });
    box.add(working);
    box.add(bar);
    setup.renderer.root.add(box);
    const message = "Working · 13m · esc stop";
    const barColors = { active: "#e0703e", dim: "#3a3a3a" };
    try {
        for (const [nowMs, expected] of [[375, "██▒░░░"], [625, "▒███▒░"]] as const) {
            const shimmer = renderTuiWorkingAnimation("shimmer", workingShimmerFrame(nowMs), message, shimmerColors);
            const cells = renderTuiActivityBar("thinking", 2, nowMs, barColors);
            setTextContent(working, shimmer);
            setTextContent(bar, new StyledText(cells.map((cell) => fg(cell.color)(cell.glyph))));
            await setup.renderOnce();
            const rows = setup.captureCharFrame().split("\n");
            expect(rows[0]!.slice(0, message.length + 2)).toBe(`${message}  `);
            expect(rows[1]!.slice(0, 8)).toBe(`${expected}  `);
            const spans = setup.captureSpans().lines;
            expect(spans[0]!.spans[0]!.fg.equals(shimmer.chunks[0]!.fg!)).toBe(true);
            expect(spans[1]!.spans[0]!.fg.equals(parseColor(cells[0]!.color))).toBe(true);
        }
    } finally {
        setup.renderer.destroy();
    }
});

test("TUI activity pulse advances an ActiveGrid-style shaded rail", () => {
    const pulse = renderTuiActivityPulse(4, "thinking · 2s", colors);
    expect(plainText(pulse)).toBe("░░▒▓█▓▒ thinking · 2s");
    expect(pulse.chunks.map((chunk) => String(chunk.fg))).toEqual([
        "rgba(0.36, 0.39, 0.44, 1.00)",
        "rgba(0.36, 0.39, 0.44, 1.00)",
        "rgba(0.72, 0.71, 0.85, 1.00)",
        "rgba(0.72, 0.71, 0.85, 1.00)",
        "rgba(0.48, 0.64, 0.97, 1.00)",
        "rgba(0.72, 0.71, 0.85, 1.00)",
        "rgba(0.72, 0.71, 0.85, 1.00)",
        "rgba(0.48, 0.64, 0.97, 1.00)",
    ]);
    expect(plainText(renderTuiActivityPulse(5, "thinking · 2s", colors)))
        .toBe("▒░░▒▓█▓ thinking · 2s");
});

test("TUI activity pulse wraps cleanly in both directions", () => {
    expect(plainText(renderTuiActivityPulse(7, "working", colors)))
        .toBe("█▓▒░░▒▓ working");
    expect(plainText(renderTuiActivityPulse(-1, "working", colors)))
        .toBe("▓▒░░▒▓█ working");
});

test("TUI symmetric wave mirrors inward and outward by default", () => {
    expect(plainText(renderTuiActivityAnimation(
        "symmetric_wave",
        0,
        "thinking",
        colors,
    ))).toBe("▪···▪ thinking");
    expect(plainText(renderTuiActivityAnimation(
        "symmetric_wave",
        2,
        "thinking",
        colors,
    ))).toBe("··▪·· thinking");
    expect(plainText(renderTuiActivityAnimation(
        "symmetric_wave",
        3,
        "thinking",
        colors,
    ))).toBe("·▪·▪· thinking");
});

test("TUI activity animation can use Braille or disable motion", () => {
    expect(plainText(renderTuiActivityAnimation(
        "braille",
        1,
        "working",
        colors,
    ))).toBe("⠙ working");
    expect(plainText(renderTuiActivityAnimation(
        "off",
        100,
        "working",
        colors,
    ))).toBe("working");
});

test("TUI shimmer diffuses a dark band across the bold activity verb, with no lead glyph", () => {
    const shimmer = renderTuiActivityAnimation(
        "shimmer",
        12,
        "working · 2s · esc stop",
        shimmerColors,
    );
    expect(plainText(shimmer)).toBe("working · 2s · esc stop");
    expect(shimmer.chunks.map((chunk) => String(chunk.fg))).toEqual([
        "rgba(0.26, 0.33, 0.50, 1.00)",
        "rgba(0.24, 0.29, 0.44, 1.00)",
        "rgba(0.23, 0.28, 0.42, 1.00)",
        "rgba(0.24, 0.29, 0.44, 1.00)",
        "rgba(0.26, 0.33, 0.50, 1.00)",
        "rgba(0.30, 0.39, 0.59, 1.00)",
        "rgba(0.35, 0.45, 0.69, 1.00)",
        "rgba(0.48, 0.64, 0.97, 1.00)",
    ]);
    const dimShimmer = renderTuiActivityAnimation(
        "shimmer",
        15,
        "working 🚀",
        shimmerColors,
    );
    expect(plainText(dimShimmer)).toBe("working 🚀");
    expect(shimmer.chunks.slice(0, 7).every((chunk) => chunk.attributes === 1))
        .toBe(true);
    expect(shimmer.chunks.at(-1)?.attributes).toBe(0);
    expect(plainText(renderTuiActivityAnimation(
        "shimmer",
        0,
        " waiting",
        shimmerColors,
    ))).toBe(" waiting");
});

test("TUI activity animation accepts a numeric width", () => {
    expect(plainText(renderTuiActivityAnimation(
        "symmetric_wave",
        0,
        "working",
        colors,
        7,
    ))).toBe("▪·····▪ working");
    expect(plainText(renderTuiActivityAnimation(
        "symmetric_wave",
        0,
        "working",
        colors,
        2,
    ))).toBe("▪▪ working");
    expect(plainText(renderTuiActivityAnimation(
        "conveyor",
        2,
        "working",
        colors,
        5,
    ))).toBe("▒▓█▓▒ working");
});

test("TUI spokes spin a one-cell four-spoke glyph", () => {
    expect([0, 1, 2, 3, 4].map((frame) => plainText(
        renderTuiSpokes(frame, "4 subagents running", colors),
    ))).toEqual([
        "│ 4 subagents running",
        "/ 4 subagents running",
        "─ 4 subagents running",
        "\\ 4 subagents running",
        "│ 4 subagents running",
    ]);
});


function plainText(styled: StyledText): string {
    return styled.chunks.map((chunk) => chunk.text).join("");
}

test("a shimmered title keeps its text and moves its band with the frame", () => {
    const text = (frame: number) => tuiShimmerChunks(frame, "Counting sheep  ", "#EEEEEE", "#5C6370");
    expect(text(0).map((chunk) => chunk.text).join("")).toBe("Counting sheep  ");
    expect(text(12).map((chunk) => chunk.fg)).not.toEqual(text(0).map((chunk) => chunk.fg));
});
