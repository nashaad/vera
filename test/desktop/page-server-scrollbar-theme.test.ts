import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { setupThemeReceiver } from "../../clients/page-server/theme-receiver.ts";
import { applyTheme } from "../../clients/ui/src/theme/apply.ts";
import { BUILTIN_THEME_REGISTRY } from "../../clients/ui/src/theme/registry.ts";

function scrollbarRules(path: string): string[] {
    const css = readFileSync(new URL(path, import.meta.url), "utf8");
    return [...css.matchAll(/::-webkit-scrollbar(?:-thumb|-track)?\s*\{([^}]*)\}/g)]
        .map((match) => match[0].replace(/\s+/g, " ").trim());
}

describe("page server scrollbar theme", () => {
    test("matches GUI scrollbar rules using theme tokens", () => {
        const pageServer = scrollbarRules("../../clients/page-server/styles.css");
        const gui = scrollbarRules("../../clients/ui/src/styles/base.css");
        expect(pageServer).toHaveLength(3);
        expect(pageServer).toEqual(gui);
        expect(pageServer[1]).toContain("var(--vera-scrollbar)");
        expect(pageServer[2]).toContain("transparent");
    });

    test("applies the sender scheme and scrollbar token for each built-in theme", () => {
        const listeners = new Map<string, EventListener>();
        const received = new Map<string, string>();
        const acknowledgements: unknown[] = [];
        const parent = { postMessage: (message: unknown) => acknowledgements.push(message) };
        const root = {
            style: { setProperty: (name: string, value: string) => received.set(name, value) },
            setAttribute: () => {},
            removeAttribute: () => {},
        };
        const document = {
            documentElement: root,
            addEventListener: () => {},
            removeEventListener: () => {},
        };
        const target = {
            parent,
            document,
            addEventListener: (name: string, listener: EventListener) => listeners.set(name, listener),
            removeEventListener: (name: string) => listeners.delete(name),
        } as unknown as Window;
        const dispose = setupThemeReceiver(target);
        try {
            const schemes = new Set<string>();
            for (const [index, theme] of BUILTIN_THEME_REGISTRY.entries()) {
                const properties = new Map<string, string>();
                const attributes = new Map<string, string>();
                applyTheme(theme.name, {
                    style: { setProperty: (name, value) => properties.set(name, value) },
                    setAttribute: (name, value) => attributes.set(name, value),
                });
                const scheme = attributes.get("data-color-scheme");
                schemes.add(scheme!);
                const scrollbar = properties.get("--vera-scrollbar");
                expect(scrollbar).toBeDefined();
                listeners.get("message")?.({
                    source: parent,
                    origin: "file://",
                    data: {
                        channel: "vera-page-server-theme-v1",
                        kind: "theme",
                        serial: index,
                        scheme,
                        density: "default",
                        reduceMotion: "false",
                        tokens: { "--vera-scrollbar": scrollbar },
                    },
                } as unknown as Event);
                expect(received.get("color-scheme")).toBe(theme.colorScheme);
                expect(received.get("--vera-scrollbar")).toBe(scrollbar);
                expect(acknowledgements.at(-1)).toEqual({ channel: "vera-page-server-theme-v1", kind: "applied", serial: index });
            }
            expect([...schemes].sort()).toEqual(["dark", "light"]);
        } finally {
            dispose();
        }
    });
});
