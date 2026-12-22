import { expect, test } from "bun:test";

import { parsePreviewSvg, type PreviewNode } from "../../clients/ui/src/pagepane/preview-svg.ts";

const GOOD = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10" fill="none" stroke="#8a8f98" stroke-width="1.5"><g transform="rotate(10 5 5)"><rect x="1" y="1" width="4" height="4" rx="1"/></g><path d="M0 0L5 5"/></svg>';

function everything(node: PreviewNode | undefined): string {
    return node === undefined ? "" : JSON.stringify(node);
}

function names(node: PreviewNode): string[] {
    return [node.name, ...node.children.flatMap(names)];
}

test("@core a geometry-only preview keeps its shapes and attributes", () => {
    const svg = parsePreviewSvg(GOOD)!;
    expect(svg.name).toBe("svg");
    expect(svg.props.viewBox).toBe("0 0 10 10");
    expect(svg.props.strokeWidth).toBe("1.5");
    expect(svg.children[0]!.props.transform).toBe("rotate(10 5 5)");
    expect(svg.children[0]!.children[0]!.props).toEqual({ x: "1", y: "1", width: "4", height: "4", rx: "1" });
    expect(svg.children[1]!.props.d).toBe("M0 0L5 5");
});

test("@core unlisted elements are dropped with everything inside them", () => {
    const hostile = '<svg><script>x()</script><foreignObject><rect width="1"/></foreignObject><style>a{}</style><a href="https://x"><rect width="2"/></a><use href="#a"/><image href="https://x"/><text>hi</text><circle r="3"/></svg>';
    const svg = parsePreviewSvg(hostile)!;
    expect(names(svg)).toEqual(["svg", "circle"]);
});

test("@core attributes outside the allowlist or with unsafe values are dropped", () => {
    const hostile = '<svg onload="x()" style="fill:red" href="https://x"><rect width="2" onclick="x()" fill="url(#p)" stroke="javascript:x()" height="1e3" x="5" y="&#49;"/><path d="M0 0 url(x)" stroke-linecap="round"/><g transform="translate(1)" fill="red"/></svg>';
    const svg = parsePreviewSvg(hostile)!;
    expect(svg.props).toEqual({});
    expect(svg.children[0]!.props).toEqual({ width: "2", x: "5" });
    expect(svg.children[1]!.props).toEqual({ strokeLinecap: "round" });
    expect(svg.children[2]!.props).toEqual({});
});

test("@core entities, CDATA and comments add nothing", () => {
    const svg = parsePreviewSvg('<?xml version="1.0"?><!-- c --><svg><![CDATA[<script>x()</script>]]><rect width="&#50;"/>&lt;script&gt;</svg>')!;
    expect(names(svg)).toEqual(["svg", "rect"]);
    expect(svg.children[0]!.props).toEqual({});
    expect(everything(svg)).not.toContain("script");
});

test("@core an unclosed or text-only input does not throw", () => {
    expect(names(parsePreviewSvg("<svg><g><rect")!)).toEqual(["svg", "g"]);
    expect(names(parsePreviewSvg("<svg><g><rect width=\"1\"/>")!)).toEqual(["svg", "g", "rect"]);
    expect(parsePreviewSvg("not svg")).toBeUndefined();
    expect(parsePreviewSvg('<rect width="1"/>')).toBeUndefined();
});

test("@core deep nesting and size are capped", () => {
    const deep = "<svg>" + "<g>".repeat(500) + "<rect/>" + "</g>".repeat(500) + "</svg>";
    let depth = 0;
    for (let node = parsePreviewSvg(deep); node !== undefined && node.children.length > 0; node = node.children[0]) depth += 1;
    expect(depth).toBeLessThanOrEqual(20);
    expect(parsePreviewSvg("<svg>" + " ".repeat(100000) + "</svg>")).toBeUndefined();
    expect(parsePreviewSvg("<svg>" + "<rect/>".repeat(3000) + "</svg>")).toBeUndefined();
});
