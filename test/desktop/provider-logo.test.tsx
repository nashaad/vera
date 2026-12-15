import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { Window } from "happy-dom";
import { act } from "react";
import { createRoot } from "react-dom/client";

import { ProviderLogo } from "../../clients/ui/src/models/provider-icons.tsx";
import { PROVIDER_LOGOS } from "../../clients/ui/src/models/provider-logos/index.ts";

const LOGOS_PATH = new URL("../../clients/ui/src/models/provider-logos/", import.meta.url);
const ICONS_PATH = new URL("../../clients/ui/src/models/provider-icons.tsx", import.meta.url);

interface LogoFile {
    readonly viewBox: string;
    readonly shapes: readonly (readonly [string, Readonly<Record<string, string>>])[];
}

function readLogo(id: string): LogoFile {
    return JSON.parse(readFileSync(new URL(`${id}.json`, LOGOS_PATH), "utf8"));
}

interface Probe {
    readonly render: (provider: string, name: string) => Promise<void>;
    readonly container: HTMLElement;
}

async function withProbe(body: (probe: Probe) => Promise<void>): Promise<void> {
    const window = new Window({ url: "https://example.test/" });
    const previous = new Map<string, PropertyDescriptor | undefined>();
    const globals: Record<string, unknown> = {
        window, document: window.document, navigator: window.navigator, Node: window.Node,
        HTMLElement: window.HTMLElement, Event: window.Event, IS_REACT_ACT_ENVIRONMENT: true,
    };
    for (const [key, value] of Object.entries(globals)) {
        previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
        Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    }
    const element = window.document.createElement("div");
    window.document.body.appendChild(element);
    const container = element as unknown as HTMLElement;
    const root = createRoot(container);
    const render = async (provider: string, name: string): Promise<void> => {
        await act(async () => { root.render(<ProviderLogo provider={provider} name={name} className="probe" />); });
        for (let turn = 0; turn < 20 && container.querySelector("svg") === null && provider !== "unlisted-id"; turn += 1) {
            await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
        }
    };
    try {
        await body({ render, container });
    } finally {
        await act(async () => { root.unmount(); });
        await window.happyDOM.close();
        for (const [key, descriptor] of previous) {
            if (descriptor) Object.defineProperty(globalThis, key, descriptor);
            else Reflect.deleteProperty(globalThis, key);
        }
    }
}

test("@core an unknown provider id shows its letter", async () => {
    await withProbe(async ({ render, container }) => {
        await render("unlisted-id", "Zeta Cloud");
        const logo = container.querySelector(".provider-logo");
        expect(logo?.getAttribute("data-letter")).toBe("true");
        expect(logo?.textContent).toBe("Z");
        expect(container.querySelector("svg")).toBeNull();
    });
});

test("@core a models.dev logo renders as an svg with a currentColor root fill", async () => {
    await withProbe(async ({ render, container }) => {
        await render("anthropic", "Anthropic");
        const svg = container.querySelector("svg");
        const logo = readLogo("anthropic");
        expect(svg?.getAttribute("viewBox")).toBe(logo.viewBox);
        expect(svg?.getAttribute("fill")).toBe("currentColor");
        expect(container.querySelector(".provider-logo")?.hasAttribute("data-letter")).toBe(false);
        expect(container.querySelector("path")?.getAttribute("d")).toBe(logo.shapes[0]?.[1].d ?? null);
    });
});

test("@core the openai-codex id renders the openai logo", async () => {
    await withProbe(async ({ render, container }) => {
        await render("openai-codex", "OpenAI Codex");
        const logo = readLogo("openai");
        expect(container.querySelector("path")?.getAttribute("d")).toBe(logo.shapes[0]?.[1].d ?? null);
    });
});

test("@core no pasted path in provider-icons.tsx also exists in the generated logos", () => {
    const source = readFileSync(ICONS_PATH, "utf8");
    const logos = Object.fromEntries(Object.keys(PROVIDER_LOGOS).map((id) => [id, readLogo(id)]));
    const pasted = new Set(Array.from(source.matchAll(/"(M[^"]+)"/g), (match) => match[1]));
    const listed = new Set<string>();
    const collect = (value: unknown): void => {
        if (Array.isArray(value)) {
            const attributes: unknown = value[1];
            if (value[0] === "path" && typeof attributes === "object" && attributes !== null && "d" in attributes) listed.add(String(attributes.d));
            value.forEach(collect);
        } else if (typeof value === "object" && value !== null) {
            Object.values(value).forEach(collect);
        }
    };
    collect(logos);
    expect(pasted.size).toBeGreaterThan(0);
    for (const path of pasted) expect(listed.has(path)).toBe(false);
    for (const match of source.matchAll(/^    ([a-z0-9-]+): \[/gm)) {
        expect(Object.hasOwn(logos, String(match[1]))).toBe(false);
    }
});
