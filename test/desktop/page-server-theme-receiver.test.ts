import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { ALL_THEME_TOKENS } from "../../clients/shared/theme-tokens.ts";
import { setupThemeReceiver } from "../../clients/page-server/theme-receiver.ts";
import dark from "../../clients/ui/src/theme/themes/dark.json";
import light from "../../clients/ui/src/theme/themes/light.json";

function fixture() {
    const listeners = new Map<string, EventListener>();
    const documentListeners = new Map<string, EventListener>();
    const values = new Map<string, string>();
    const attributes = new Map<string, string>([["data-theme-pending", ""]]);
    const sent: unknown[] = [];
    const parent = { postMessage: (message: unknown, origin: string) => sent.push({ message, origin }) };
    const root = { style: { setProperty: (key: string, value: string) => values.set(key, value) }, setAttribute: (key: string, value: string) => attributes.set(key, value), removeAttribute: (key: string) => attributes.delete(key) };
    const doc = { documentElement: root, visibilityState: "visible", addEventListener: (name: string, fn: EventListener) => documentListeners.set(name, fn), removeEventListener: (name: string) => documentListeners.delete(name) };
    const target = { parent, document: doc, addEventListener: (name: string, fn: EventListener) => listeners.set(name, fn), removeEventListener: (name: string) => listeners.delete(name) } as unknown as Window;
    const dispose = setupThemeReceiver(target);
    const send = (data: unknown, origin = "file://", source: unknown = parent) => listeners.get("message")?.({ data, origin, source } as unknown as Event);
    return { send, sent, values, attributes, listeners, documentListeners, dispose, parent };
}

const message = { channel: "vera-page-server-theme-v1", kind: "theme", serial: 42, scheme: "light", density: "compact", reduceMotion: "true", tokens: { "--vera-surface": "#123456", "--vera-text": "#abcdef" } };

describe("page server theme receiver", () => {
    test("applies imported values, acknowledges and reannounces on show", () => {
        const f = fixture();
        expect(f.sent).toEqual([{ message: { channel: message.channel, kind: "available" }, origin: "file://" }]);
        f.send(message);
        expect(f.values.get("--vera-surface")).toBe("#123456");
        expect(f.values.get("color-scheme")).toBe("light");
        expect(f.attributes.get("data-density")).toBe("compact");
        expect(f.attributes.has("data-theme-pending")).toBe(false);
        expect(f.sent.at(-1)).toEqual({ message: { channel: message.channel, kind: "applied", serial: 42 }, origin: "file://" });
        f.listeners.get("pageshow")?.({} as Event);
        f.documentListeners.get("visibilitychange")?.({} as Event);
        expect(f.sent.length).toBe(4);
        f.dispose();
        expect(f.listeners.size).toBe(0);
        expect(f.documentListeners.size).toBe(0);
    });
    test("@core ignores untrusted and malformed messages and skips bad values", () => {
        const f = fixture();
        f.send(message, "https://example.com");
        f.send(message, "file://", {});
        f.send({ ...message, channel: "other" });
        f.send({ ...message, kind: "other" });
        f.send({ ...message, density: "huge" });
        for (const serial of [-1, 1.5, Infinity, Number.MAX_SAFE_INTEGER + 1, "42"]) f.send({ ...message, serial });
        f.send({ ...message, tokens: Object.fromEntries(Array.from({ length: ALL_THEME_TOKENS.length + 1 }, (_, i) => [`bad${i}`, "x"])) });
        expect(f.values.size).toBe(0);
        f.send({ ...message, tokens: { "--vera-surface": "url(https://example.com)", "--vera-text": "#abcdef", "--vera-link": "red; color: blue", "--vera-badge": "x".repeat(513), "--vera-unknown": "red" } });
        expect(f.values.get("--vera-text")).toBe("#abcdef");
        expect(f.values.has("--vera-surface")).toBe(false);
        expect(f.values.has("--vera-link")).toBe(false);
        expect(f.values.has("--vera-badge")).toBe(false);
        expect(f.values.has("--vera-unknown")).toBe(false);
        f.dispose();
    });
    test("rejects each unsafe value without discarding valid tokens", () => {
        const f = fixture();
        const invalid = ["", "URL (example)", "image-set (example)", "red;", "red{", "red}", "red\\blue", "x".repeat(513), 42];
        for (const value of invalid) {
            f.send({ ...message, tokens: { "--vera-surface": value, "--vera-text": "#abcdef" } });
            expect(f.values.has("--vera-surface")).toBe(false);
            expect(f.values.get("--vera-text")).toBe("#abcdef");
        }
        f.send({ ...message, tokens: { "--vera-surface": "x".repeat(512) } });
        expect(f.values.get("--vera-surface")).toHaveLength(512);
        f.dispose();
    });
    test("fallbacks match every resolved dark and light token", () => {
        const css = readFileSync(new URL("../../clients/page-server/styles.css", import.meta.url), "utf8");
        const blocks = [...css.matchAll(/:root\s*\{([^}]+)\}/g)].slice(0, 2);
        for (const [index, theme] of [dark, light].entries()) {
            const values = Object.fromEntries([...blocks[index]![1]!.matchAll(/--vera-([\w-]+):\s*([^;]+);/g)].map((match) => [match[1], match[2]!.trim()]));
            for (const token of ALL_THEME_TOKENS) {
                const colors = theme.colors as Record<string, string>;
                const palette = theme.palette as Record<string, string>;
                const expected = colors[token] === undefined ? (theme.values as Record<string, string>)[token] : palette[colors[token]!];
                expect(values[token]).toBe(expected);
            }
        }
    });
});
