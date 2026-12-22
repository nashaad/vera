import { isLiveElement } from "./core/types";
import type { BoardElement } from "./core/types";

// Builds a small SVG from geometry only. Text is drawn as bars, and no string from an element reaches the output.
const STROKE = "#8a8f98";
const MAX_ELEMENTS = 300;
const MAX_POINTS = 50;
const MAX_TEXT_BARS = 8;
const PADDING = 8;
const HEAD_LENGTH = 8;
const HEAD_SPREAD = Math.PI / 7;
const TEXT_BAR_HEIGHT = 5;
const EMPTY_VIEW = "0 0 160 100";
const SVG_ROOT = `preserveAspectRatio="xMidYMid meet" fill="none" stroke="${STROKE}" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"`;
// Keeps strokes and dashes at screen size whatever the drawing's scale.
const SHAPE_ATTRS = 'vector-effect="non-scaling-stroke"';

type Point = { x: number; y: number };

interface Geometry {
    type: string;
    x: number;
    y: number;
    width: number;
    height: number;
    angle: number;
    points: Point[];
    rounded: boolean;
    textLines: number;
}

export function drawPreview(elements: readonly BoardElement[]): string {
    const bounds = new Bounds();
    const shapes: string[] = [];
    for (const element of elements.filter(isLiveElement).slice(0, MAX_ELEMENTS)) {
        const geometry = readGeometry(element);
        if (geometry === null) {
            continue;
        }
        const shape = drawShape(geometry);
        if (shape === null) {
            continue;
        }
        bounds.include(geometry);
        shapes.push(rotate(shape, geometry));
    }
    if (shapes.length === 0) {
        return emptyPreview();
    }
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${bounds.viewBox()}" ${SVG_ROOT}>${shapes.join("")}</svg>`;
}

export function emptyPreview(): string {
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${EMPTY_VIEW}" preserveAspectRatio="xMidYMid meet"><text x="80" y="54" text-anchor="middle" font-family="sans-serif" font-size="12" fill="${STROKE}">Empty drawing</text></svg>`;
}

function readGeometry(element: BoardElement): Geometry | null {
    const fields = element as unknown as Record<string, unknown>;
    if (typeof fields.type !== "string") {
        return null;
    }
    const x = finite(fields.x);
    const y = finite(fields.y);
    const width = optionalNumber(fields.width);
    const height = optionalNumber(fields.height);
    const angle = optionalNumber(fields.angle);
    const points = readPoints(fields.points);
    if (x === null || y === null || width === null || height === null || angle === null || points === null) {
        return null;
    }
    return {
        type: fields.type,
        x,
        y,
        width,
        height,
        angle,
        points,
        rounded: fields.roundness !== null && fields.roundness !== undefined,
        textLines: textLineCount(fields),
    };
}

function finite(value: unknown): number | null {
    return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function optionalNumber(value: unknown): number | null {
    return value === undefined ? 0 : finite(value);
}

function readPoints(value: unknown): Point[] | null {
    if (value === undefined) {
        return [];
    }
    if (!Array.isArray(value)) {
        return null;
    }
    const points: Point[] = [];
    for (const pair of value) {
        const x = Array.isArray(pair) ? finite(pair[0]) : null;
        const y = Array.isArray(pair) ? finite(pair[1]) : null;
        if (x === null || y === null) {
            return null;
        }
        points.push({ x, y });
    }
    return points;
}

// One bar per line of text, so a note looks like a note without showing its words.
function textLineCount(fields: Record<string, unknown>): number {
    if (fields.type !== "text" || typeof fields.text !== "string") {
        return 1;
    }
    return Math.min(MAX_TEXT_BARS, fields.text.split("\n").length);
}

function drawShape(geometry: Geometry): string | null {
    const box = normalBox(geometry);
    switch (geometry.type) {
        case "rectangle":
        case "box":
        case "image":
            return rectangle(box, geometry.rounded);
        case "frame":
            return `<rect ${SHAPE_ATTRS} x="${box.x}" y="${box.y}" width="${box.width}" height="${box.height}" stroke-dasharray="6 4"/>`;
        case "ellipse":
            return `<ellipse ${SHAPE_ATTRS} cx="${round(box.x + box.width / 2)}" cy="${round(box.y + box.height / 2)}" rx="${round(box.width / 2)}" ry="${round(box.height / 2)}"/>`;
        case "diamond":
            return polygon([
                { x: box.x + box.width / 2, y: box.y },
                { x: box.x + box.width, y: box.y + box.height / 2 },
                { x: box.x + box.width / 2, y: box.y + box.height },
                { x: box.x, y: box.y + box.height / 2 },
            ]);
        case "line":
        case "freedraw":
            return polyline(absolutePoints(geometry));
        case "arrow":
            return arrow(geometry);
        case "text":
            return textBars(box, geometry.textLines);
        default:
            return null;
    }
}

function normalBox(geometry: Geometry): { x: number; y: number; width: number; height: number } {
    return {
        x: round(Math.min(geometry.x, geometry.x + geometry.width)),
        y: round(Math.min(geometry.y, geometry.y + geometry.height)),
        width: round(Math.abs(geometry.width)),
        height: round(Math.abs(geometry.height)),
    };
}

function rectangle(box: { x: number; y: number; width: number; height: number }, rounded: boolean): string {
    const radius = rounded ? round(Math.min(box.width, box.height) * 0.2) : 0;
    return `<rect ${SHAPE_ATTRS} x="${box.x}" y="${box.y}" width="${box.width}" height="${box.height}" rx="${radius}"/>`;
}

function polygon(points: Point[]): string {
    return `<polygon ${SHAPE_ATTRS} points="${formatPoints(points)}"/>`;
}

function polyline(points: Point[]): string {
    return `<polyline ${SHAPE_ATTRS} points="${formatPoints(sample(points, MAX_POINTS))}"/>`;
}

// The head points back along the last segment of the arrow's own points, not the sampled ones.
function arrow(geometry: Geometry): string {
    const absolute = absolutePoints(geometry);
    const body = polyline(absolute);
    if (absolute.length < 2) {
        return body;
    }
    const tip = absolute[absolute.length - 1];
    const before = absolute[absolute.length - 2];
    const direction = Math.atan2(tip.y - before.y, tip.x - before.x);
    const left = headPoint(tip, direction - HEAD_SPREAD);
    const right = headPoint(tip, direction + HEAD_SPREAD);
    return `${body}${polyline([left, tip, right])}`;
}

function headPoint(tip: Point, direction: number): Point {
    return { x: tip.x - HEAD_LENGTH * Math.cos(direction), y: tip.y - HEAD_LENGTH * Math.sin(direction) };
}

function textBars(box: { x: number; y: number; width: number; height: number }, lines: number): string {
    const step = box.height / lines;
    const bars: string[] = [];
    for (let line = 0; line < lines; line += 1) {
        const last = line === lines - 1;
        const width = last ? round(box.width * 0.6) : box.width;
        const y = round(box.y + line * step + step / 2 - TEXT_BAR_HEIGHT / 2);
        bars.push(`<rect x="${box.x}" y="${y}" width="${width}" height="${TEXT_BAR_HEIGHT}" rx="2.5" fill="${STROKE}" fill-opacity="0.35" stroke="none"/>`);
    }
    return bars.join("");
}

// A rotated shape turns around the centre of its own box.
function rotate(shape: string, geometry: Geometry): string {
    if (geometry.angle === 0) {
        return shape;
    }
    const degrees = Math.round((geometry.angle * 180) / Math.PI);
    const cx = round(geometry.x + geometry.width / 2);
    const cy = round(geometry.y + geometry.height / 2);
    return `<g transform="rotate(${degrees} ${cx} ${cy})">${shape}</g>`;
}

function absolutePoints(geometry: Geometry): Point[] {
    return geometry.points.map((point) => ({ x: geometry.x + point.x, y: geometry.y + point.y }));
}

// Evenly spaced points, so a long stroke keeps its shape at a fixed size.
function sample(points: Point[], max: number): Point[] {
    if (points.length <= max) {
        return points;
    }
    const picked: Point[] = [];
    for (let index = 0; index < max; index += 1) {
        picked.push(points[Math.round((index * (points.length - 1)) / (max - 1))]);
    }
    return picked;
}

function formatPoints(points: Point[]): string {
    return points.map((point) => `${round(point.x)},${round(point.y)}`).join(" ");
}

function round(value: number): number {
    return Math.round(value);
}

class Bounds {
    private minX = Infinity;
    private minY = Infinity;
    private maxX = -Infinity;
    private maxY = -Infinity;

    include(geometry: Geometry): void {
        const corners = [
            { x: geometry.x, y: geometry.y },
            { x: geometry.x + geometry.width, y: geometry.y + geometry.height },
            ...absolutePoints(geometry),
        ];
        for (const corner of corners) {
            this.add(corner.x, corner.y);
        }
        if (geometry.angle !== 0) {
            this.includeRotated(geometry, corners);
        }
    }

    // A rotated shape can reach past its unrotated corners, so the box grows to the farthest point from the centre.
    private includeRotated(geometry: Geometry, corners: Point[]): void {
        const cx = geometry.x + geometry.width / 2;
        const cy = geometry.y + geometry.height / 2;
        const radius = Math.max(...corners.map((corner) => Math.hypot(corner.x - cx, corner.y - cy)));
        this.add(cx - radius, cy - radius);
        this.add(cx + radius, cy + radius);
    }

    private add(x: number, y: number): void {
        this.minX = Math.min(this.minX, x);
        this.minY = Math.min(this.minY, y);
        this.maxX = Math.max(this.maxX, x);
        this.maxY = Math.max(this.maxY, y);
    }

    viewBox(): string {
        const x = Math.floor(this.minX) - PADDING;
        const y = Math.floor(this.minY) - PADDING;
        const width = Math.max(1, Math.ceil(this.maxX) - Math.floor(this.minX) + 2 * PADDING);
        const height = Math.max(1, Math.ceil(this.maxY) - Math.floor(this.minY) + 2 * PADDING);
        return `${x} ${y} ${width} ${height}`;
    }
}

// A picture is cached for good only when the address names the board's current revision.
export function previewHeaders(current: boolean): Record<string, string> {
    return {
        "content-type": "image/svg+xml; charset=utf-8",
        "cache-control": current ? "private, max-age=31536000, immutable" : "private, no-cache",
    };
}
