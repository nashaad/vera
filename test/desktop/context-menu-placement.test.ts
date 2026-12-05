import { describe, expect, test } from "bun:test";

import { placeMenu } from "../../clients/ui/src/workbench/ContextMenu.tsx";

const viewport = { width: 1200, height: 800 };
const size = { width: 202, height: 300 };

describe("placeMenu", () => {
    test("@core start alignment uses the anchor's left edge", () => {
        expect(placeMenu({ x: 400, y: 200 }, size, viewport)).toEqual({ x: 400, y: 200 });
    });

    test("@core end alignment puts the menu's right edge at the anchor", () => {
        expect(placeMenu({ x: 1080, y: 200 }, size, viewport, "end")).toEqual({ x: 878, y: 200 });
    });

    test("@core an end-aligned menu near the right edge keeps an edge margin", () => {
        const placed = placeMenu({ x: 1200, y: 200 }, size, viewport, "end");
        expect(placed.x).toBe(1200 - 202 - 8);
        expect(placed.x + size.width).toBe(1192);
    });

    test("a start-aligned menu near the right edge is clamped inside", () => {
        expect(placeMenu({ x: 1150, y: 200 }, size, viewport).x).toBe(1200 - 202 - 8);
    });

    test("the top is clamped at both edges", () => {
        expect(placeMenu({ x: 400, y: 0 }, size, viewport).y).toBe(8);
        expect(placeMenu({ x: 400, y: 700 }, size, viewport).y).toBe(800 - 300 - 8);
    });

    test("@core a menu that does not fit below opens above the trigger", () => {
        expect(placeMenu({ x: 400, y: 790, top: 770 }, size, viewport, "end")).toEqual({ x: 198, y: 466 });
    });

    test("without the trigger's top, a menu near the bottom stays clamped", () => {
        expect(placeMenu({ x: 400, y: 790 }, size, viewport)).toEqual({ x: 400, y: 492 });
    });

    test("a menu keeps the clamped position when there is no room above either", () => {
        expect(placeMenu({ x: 400, y: 790, top: 120 }, size, viewport).y).toBe(492);
    });

    test("a menu that fits below stays below even when the trigger's top is given", () => {
        expect(placeMenu({ x: 400, y: 100, top: 80 }, size, viewport).y).toBe(100);
    });

    test("a menu wider than the window still starts at the edge margin", () => {
        const narrow = { width: 100, height: 800 };
        expect(placeMenu({ x: 50, y: 0 }, size, narrow).x).toBe(8);
    });
});
