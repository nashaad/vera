import { describe, expect, test } from "bun:test";
import { drawPreview } from "../preview";
import type { BoardElement } from "../core/types";

function elements(...items: Record<string, unknown>[]): BoardElement[] {
    return items.map((item) => ({ isDeleted: false, angle: 0, ...item })) as unknown as BoardElement[];
}

function count(svg: string, pattern: string): number {
    return svg.split(pattern).length - 1;
}

describe("drawPreview", () => {
    test("an empty drawing gives an empty-state picture with its label and no shapes", () => {
        const svg = drawPreview([]);
        expect(svg).toContain("Empty drawing");
        expect(count(svg, "<rect")).toBe(0);
        expect(count(svg, "<polyline")).toBe(0);
    });

    test("a rectangle draws a plain rect at its box, and a rounded one gets a corner radius", () => {
        const plain = drawPreview(elements({ type: "rectangle", x: 10, y: 20, width: 30, height: 40 }));
        expect(plain).toContain('x="10" y="20" width="30" height="40" rx="0"');
        const rounded = drawPreview(elements({ type: "rectangle", x: 0, y: 0, width: 50, height: 50, roundness: { type: 3 } }));
        expect(rounded).toContain('rx="10"');
    });

    test("an ellipse is drawn from its centre and radii", () => {
        const svg = drawPreview(elements({ type: "ellipse", x: 0, y: 0, width: 40, height: 20 }));
        expect(svg).toContain('<ellipse vector-effect="non-scaling-stroke" cx="20" cy="10" rx="20" ry="10"/>');
    });

    test("a diamond is a four-point polygon through the middle of each side", () => {
        const svg = drawPreview(elements({ type: "diamond", x: 0, y: 0, width: 20, height: 20 }));
        expect(svg).toContain('points="10,0 20,10 10,20 0,10"');
    });

    test("a line is a polyline offset by the element's position", () => {
        const svg = drawPreview(elements({ type: "line", x: 5, y: 5, width: 10, height: 10, points: [[0, 0], [10, 10]] }));
        expect(svg).toContain('points="5,5 15,15"');
    });

    test("a freedraw stroke is a polyline", () => {
        const svg = drawPreview(elements({ type: "freedraw", x: 0, y: 0, width: 4, height: 4, points: [[0, 0], [2, 3], [4, 4]] }));
        expect(count(svg, "<polyline")).toBe(1);
    });

    test("an arrow is a body polyline plus a two-line head", () => {
        const svg = drawPreview(elements({ type: "arrow", x: 0, y: 0, width: 100, height: 0, points: [[0, 0], [100, 0]] }));
        expect(count(svg, "<polyline")).toBe(2);
    });

    test("text is one faint bar per line, never the words", () => {
        const svg = drawPreview(elements({ type: "text", x: 0, y: 0, width: 80, height: 40, text: "SECRETWORD\nsecond line" }));
        expect(count(svg, 'fill-opacity="0.35"')).toBe(2);
        expect(svg).not.toContain("SECRETWORD");
        expect(svg).not.toContain("second line");
    });

    test("a frame is a dashed rect, and an image is a plain rect", () => {
        const frame = drawPreview(elements({ type: "frame", x: 0, y: 0, width: 30, height: 30 }));
        expect(frame).toContain('stroke-dasharray="6 4"');
        const image = drawPreview(elements({ type: "image", x: 0, y: 0, width: 30, height: 30 }));
        expect(count(image, "<rect")).toBe(1);
    });

    test("deleted elements are skipped", () => {
        const svg = drawPreview(elements({ type: "rectangle", x: 0, y: 0, width: 30, height: 30, isDeleted: true }));
        expect(count(svg, "<rect")).toBe(0);
        expect(svg).toContain("Empty drawing");
    });

    test("a rotated shape turns around the centre of its box", () => {
        const svg = drawPreview(elements({ type: "rectangle", x: 0, y: 0, width: 40, height: 20, angle: Math.PI / 2 }));
        expect(svg).toContain('<g transform="rotate(90 20 10)">');
    });

    test("the picture holds at most 300 live elements, the first 300 in z-order", () => {
        const many = Array.from({ length: 301 }, (_, index) => ({ type: "rectangle", x: index * 10, y: 0, width: 5, height: 5 }));
        const svg = drawPreview(elements(...many));
        expect(count(svg, "<rect")).toBe(300);
        expect(svg).toContain('x="2980"');
        expect(svg).not.toContain('x="3000"');
    });

    test("a line keeps at most 50 points, sampled evenly from the start to the end", () => {
        const points = Array.from({ length: 500 }, (_, index) => [index, 0]);
        const svg = drawPreview(elements({ type: "freedraw", x: 0, y: 0, width: 499, height: 0, points }));
        const coordinates = /points="([^"]*)"/.exec(svg)?.[1].split(" ") ?? [];
        expect(coordinates.length).toBe(50);
        expect(coordinates[0]).toBe("0,0");
        expect(coordinates[49]).toBe("499,0");
    });

    test("elements with non-finite numbers are ignored", () => {
        const svg = drawPreview(
            elements(
                { type: "rectangle", x: Number.NaN, y: 0, width: 10, height: 10 },
                { type: "ellipse", x: 0, y: 0, width: Number.POSITIVE_INFINITY, height: 10 },
                { type: "freedraw", x: 0, y: 0, width: 1, height: 1, points: [[0, Number.NaN]] },
            ),
        );
        expect(svg).toContain("Empty drawing");
        expect(svg).not.toContain("NaN");
        expect(svg).not.toContain("Infinity");
    });

    test("an unknown element type draws nothing and its name never reaches the output", () => {
        const svg = drawPreview(elements({ type: "<script>alert(1)</script>", x: 0, y: 0, width: 10, height: 10 }));
        expect(svg).not.toContain("script");
        expect(svg).toContain("Empty drawing");
    });

    test("the view box is the drawing's bounds plus padding", () => {
        const svg = drawPreview(elements({ type: "rectangle", x: 10, y: 20, width: 30, height: 40 }));
        expect(svg).toContain('viewBox="2 12 46 56"');
    });

    test("element text never appears anywhere in the picture", () => {
        const svg = drawPreview(elements({ type: "text", x: 0, y: 0, width: 60, height: 20, text: "PRIVATE", fontFamily: "PRIVATE" }));
        expect(svg).not.toContain("PRIVATE");
    });
});
