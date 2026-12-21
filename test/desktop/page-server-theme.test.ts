import { describe, expect, test } from "bun:test";

import { PageServerThemeController } from "../../clients/ui/src/views/page-server-theme.ts";
import { ALL_TOKENS } from "../../clients/ui/src/theme/tokens.ts";

interface PostedTheme {
    readonly message: Record<string, unknown>;
    readonly origin: string;
}

interface TestFrame {
    readonly element: HTMLIFrameElement;
    readonly child: Window;
    readonly posts: PostedTheme[];
    readonly hide: (hidden: boolean) => void;
}

function fixture() {
    const properties = new Map(ALL_TOKENS.map((token) => [`--vera-${token}`, `value-${token}`]));
    const attributes = new Map([
        ["data-color-scheme", "dark"],
        ["data-density", "default"],
        ["data-reduce-motion", "false"],
    ]);
    let message: ((event: MessageEvent) => void) | undefined;
    let visibility: (() => void) | undefined;
    let changed: MutationCallback | undefined;
    let disconnected = 0;
    let empty = 0;
    let nextId = 0;
    const timers = new Map<number, () => void>();
    const frames = new Map<number, FrameRequestCallback>();
    const root = {
        style: { getPropertyValue: (name: string) => properties.get(name) ?? "" },
        getAttribute: (name: string) => attributes.get(name) ?? null,
    };
    const doc = {
        documentElement: root,
        visibilityState: "visible",
        addEventListener: (_name: string, listener: () => void) => { visibility = listener; },
        removeEventListener: () => { visibility = undefined; },
    };
    const target = {
        addEventListener: (_name: string, listener: (event: MessageEvent) => void) => { message = listener; },
        removeEventListener: () => { message = undefined; },
        requestAnimationFrame: (callback: FrameRequestCallback) => { const id = ++nextId; frames.set(id, callback); return id; },
        cancelAnimationFrame: (id: number) => { frames.delete(id); },
        setTimeout: (callback: () => void) => { const id = ++nextId; timers.set(id, callback); return id; },
        clearTimeout: (id: number | undefined) => { if (id !== undefined) timers.delete(id); },
    };
    const observer = {
        observe: () => {},
        disconnect: () => { disconnected++; },
    };
    const controller = new PageServerThemeController(
        target as unknown as Window,
        doc as unknown as Document,
        () => { empty++; },
        (callback) => { changed = callback; return observer as unknown as MutationObserver; },
    );
    function frame(): TestFrame {
        let hidden = false;
        const posts: PostedTheme[] = [];
        const attributes = new Set<string>();
        const child = { postMessage: (value: Record<string, unknown>, origin: string) => posts.push({ message: value, origin }) };
        const element = {
            isConnected: true,
            setAttribute: (name: string) => { attributes.add(name); },
            removeAttribute: (name: string) => { attributes.delete(name); },
            hasAttribute: (name: string) => attributes.has(name),
            contentWindow: child,
            closest: () => hidden ? {} : null,
        };
        return {
            element: element as unknown as HTMLIFrameElement,
            child: child as unknown as Window,
            posts,
            hide: (value) => { hidden = value; },
        };
    }
    return {
        controller, properties, attributes, frame,
        change: () => changed?.([], observer as unknown as MutationObserver),
        flush: () => {
            const current = [...frames.values()];
            frames.clear();
            for (const callback of current) callback(0);
        },
        expire: () => {
            const current = [...timers.values()];
            timers.clear();
            for (const callback of current) callback();
        },
        send: (source: unknown, origin: string, data: object) => message?.({ source, origin, data } as MessageEvent),
        setVisible: (visible: boolean) => { doc.visibilityState = visible ? "visible" : "hidden"; visibility?.(); },
        scheduled: () => frames.size,
        timers: () => timers.size,
        disconnected: () => disconnected,
        empty: () => empty,
        listening: () => message !== undefined || visibility !== undefined,
    };
}

const origin = "http://127.0.0.1:8215";
const channel = "vera-page-server-theme-v1";

describe("page server theme delivery", () => {
    test("@core shares one observer and coalesces changes for every visible frame", () => {
        const f = fixture();
        const first = f.frame();
        const second = f.frame();
        const a = f.controller.attach(first.element, origin);
        const b = f.controller.attach(second.element, origin);
        try {
            expect(first.posts).toHaveLength(1);
            expect(second.posts).toHaveLength(1);
            f.properties.set("--vera-surface", "#123456");
            f.properties.set("--vera-text", "#abcdef");
            f.attributes.set("data-color-scheme", "light");
            f.attributes.set("data-density", "compact");
            f.attributes.set("data-reduce-motion", "true");
            f.change(); f.change(); f.change();
            expect(f.scheduled()).toBe(1);
            f.flush();
            expect(first.posts).toHaveLength(2);
            expect(second.posts).toHaveLength(2);
            const sent = first.posts[1]!;
            expect(sent.origin).toBe(origin);
            expect(sent.message).toMatchObject({ channel, kind: "theme", scheme: "light", density: "compact", reduceMotion: "true" });
            const tokens = sent.message.tokens as Record<string, string>;
            expect(Object.keys(tokens)).toHaveLength(ALL_TOKENS.length);
            expect(tokens["--vera-surface"]).toBe("#123456");
            expect(tokens["--vera-text"]).toBe("#abcdef");
            f.change(); f.flush();
            expect(first.posts).toHaveLength(2);
        } finally { a.dispose(); b.dispose(); }
        expect(f.disconnected()).toBe(1);
        expect(f.empty()).toBe(1);
        expect(f.listening()).toBe(false);
        expect(f.scheduled()).toBe(0);
        expect(f.timers()).toBe(0);
    });

    test("announcements and reloads resend, with source and origin checks", () => {
        const f = fixture();
        const frame = f.frame();
        const registration = f.controller.attach(frame.element, origin);
        try {
            f.send({}, origin, { channel, kind: "available" });
            f.send(frame.child, "http://other.test", { channel, kind: "available" });
            f.send(frame.child, origin, { channel: "other", kind: "available" });
            f.send(frame.child, origin, { channel, kind: "unknown" });
            expect(frame.posts).toHaveLength(1);
            f.send(frame.child, origin, { channel, kind: "available" });
            registration.loaded();
            expect(frame.posts).toHaveLength(3);
            expect(frame.posts.every((post) => post.origin === origin)).toBe(true);
        } finally { registration.dispose(); }
    });

    test("@core the frame is revealed only after the current theme or the fallback deadline", () => {
        const f = fixture();
        const frame = f.frame();
        const registration = f.controller.attach(frame.element, origin);
        try {
            expect(frame.element.hasAttribute("data-page-server-theme-pending")).toBe(true);
            const first = frame.posts[0]!.message.serial;
            f.properties.set("--vera-surface", "#ffeedd");
            f.send(frame.child, origin, { channel, kind: "applied", serial: first });
            expect(frame.element.hasAttribute("data-page-server-theme-pending")).toBe(true);
            expect(frame.posts).toHaveLength(2);
            f.send(frame.child, origin, { channel, kind: "applied", serial: first });
            expect(frame.element.hasAttribute("data-page-server-theme-pending")).toBe(true);
            f.send(frame.child, origin, { channel, kind: "applied", serial: frame.posts[1]!.message.serial });
            expect(frame.element.hasAttribute("data-page-server-theme-pending")).toBe(false);
            expect(f.timers()).toBe(0);
        } finally { registration.dispose(); }

        const other = fixture();
        const oldPage = other.frame();
        const oldRegistration = other.controller.attach(oldPage.element, origin);
        expect(oldPage.element.hasAttribute("data-page-server-theme-pending")).toBe(true);
        other.expire();
        expect(oldPage.element.hasAttribute("data-page-server-theme-pending")).toBe(false);
        oldRegistration.dispose();
    });

    test("hidden frames catch up on show and a hidden window catches up on return", () => {
        const f = fixture();
        const visible = f.frame();
        const hidden = f.frame();
        const a = f.controller.attach(visible.element, origin);
        const b = f.controller.attach(hidden.element, origin);
        try {
            hidden.hide(true);
            f.properties.set("--vera-surface", "#334455");
            f.change(); f.flush();
            expect(visible.posts).toHaveLength(2);
            expect(hidden.posts).toHaveLength(1);
            hidden.hide(false);
            b.loaded();
            expect(hidden.posts).toHaveLength(2);
            expect((hidden.posts[1]!.message.tokens as Record<string, string>)["--vera-surface"]).toBe("#334455");
            f.setVisible(false);
            f.properties.set("--vera-surface", "#556677");
            f.change();
            expect(f.scheduled()).toBe(0);
            f.setVisible(true);
            expect(visible.posts).toHaveLength(3);
            expect(hidden.posts).toHaveLength(3);
            expect(visible.element.hasAttribute("data-page-server-theme-pending")).toBe(true);
            expect((visible.posts[2]!.message.tokens as Record<string, string>)["--vera-surface"]).toBe("#556677");
        } finally { a.dispose(); b.dispose(); }
    });

    test("disposal cancels a queued frame and leaves no listeners", () => {
        const f = fixture();
        const frame = f.frame();
        const registration = f.controller.attach(frame.element, origin);
        f.change();
        expect(f.scheduled()).toBe(1);
        registration.dispose();
        registration.dispose();
        registration.loaded();
        expect(f.scheduled()).toBe(0);
        expect(f.timers()).toBe(0);
        expect(f.disconnected()).toBe(1);
        expect(f.listening()).toBe(false);
        expect(frame.posts).toHaveLength(1);
    });
});
