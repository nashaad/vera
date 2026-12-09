const MAX_LENGTH = 64;
const HEX = /^#([0-9a-fA-F]{3,4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;
const FUNCTIONAL = /^rgba?\(\s*(\d{1,3})\s*[,\s]\s*(\d{1,3})\s*[,\s]\s*(\d{1,3})\s*(?:[,/]\s*[\d.]+%?\s*)?\)$/;

// Reduces a CSS color from the page to an opaque six-digit hex the window accepts.
// Hex digit order differs between CSS and the window API once alpha is present,
// so alpha is dropped here instead of being passed along.
export function parseWindowBackground(value: unknown): string | undefined {
    if (typeof value !== "string" || value.length > MAX_LENGTH) return undefined;
    const text = value.trim();
    const hex = HEX.exec(text)?.[1];
    if (hex !== undefined) return fromHexDigits(hex);
    const channels = FUNCTIONAL.exec(text);
    if (channels === null) return undefined;
    const rgb = [channels[1], channels[2], channels[3]].map((channel) => Number(channel));
    return rgb.every((channel) => channel <= 255) ? toHex(rgb) : undefined;
}

function fromHexDigits(digits: string): string {
    const full = digits.length <= 4
        ? [...digits].map((digit) => `${digit}${digit}`).join("")
        : digits;
    return `#${full.slice(0, 6).toLowerCase()}`;
}

function toHex(channels: readonly number[]): string {
    return `#${channels.map((channel) => channel.toString(16).padStart(2, "0")).join("")}`;
}

type WindowBackdrop = "transparent" | "acrylic";

interface WindowBackgroundTarget {
    setBackgroundColor(color: string): void;
    setBackgroundMaterial(material: "acrylic" | "auto"): void;
}

export function windowBackdrop(platform: string, version: string): WindowBackdrop | undefined {
    if (platform === "darwin") return "transparent";
    const [major, , build] = version.split(".").map(Number);
    if (platform === "win32" && (major ?? 0) >= 10 && (build ?? 0) >= 22621) return "acrylic";
    return undefined;
}

const acrylicWindows = new WeakSet<WindowBackgroundTarget>();

export function applyWindowBackground(
    window: WindowBackgroundTarget,
    backdrop: WindowBackdrop | undefined,
    color: unknown,
    requested: unknown,
): void {
    const solid = parseWindowBackground(color);
    if (solid === undefined) return;

    const translucent = backdrop !== undefined && requested === true;
    if (backdrop === "acrylic" && translucent !== acrylicWindows.has(window)) {
        window.setBackgroundMaterial(translucent ? "acrylic" : "auto");
        if (translucent) acrylicWindows.add(window);
        else acrylicWindows.delete(window);
    }
    window.setBackgroundColor(translucent ? "#00000000" : solid);
}
