import { afterEach, expect, test } from "bun:test";
import { NO_SESSION_TAGS, setTagColor, setTagIcon } from "../../clients/ui/src/protocol/session-tags.ts";
import { currentToasts } from "../../clients/ui/src/overlays/toasts.ts";
import { resetSessionTags, setSessionTagColor, setSessionTagIcon } from "../../clients/ui/src/state/useSessionTags.ts";

afterEach(() => { resetSessionTags(); });

test("session and project ids keep separate tag entries", () => {
    const sessionIcon = { kind: "emoji", emoji: "🦜" } as const;
    const projectIcon = { kind: "glyph", glyph: 9, color: "green" } as const;
    const tags = setTagIcon(setTagIcon(NO_SESSION_TAGS, "crow", sessionIcon), "proj_01j9z6v8m3", projectIcon);
    expect(tags.sessions.crow?.icon).toEqual(sessionIcon);
    expect(tags.sessions["proj_01j9z6v8m3"]?.icon).toEqual(projectIcon);
    expect(setTagIcon(tags, "proj_01j9z6v8m3", undefined).sessions.crow?.icon).toEqual(sessionIcon);
});

test("session tag early edits wait in order and continue after a failed write", async () => {
    let releaseLoad!: (value: typeof NO_SESSION_TAGS) => void;
    const initial = new Promise<typeof NO_SESSION_TAGS>((resolve) => { releaseLoad = resolve; });
    let releaseWrite!: () => void;
    const firstWrite = new Promise<void>((resolve) => { releaseWrite = resolve; });
    let disk = setTagColor(NO_SESSION_TAGS, "sail", "blue");
    let loads = 0;
    const calls: string[] = [];
    const global = globalThis as unknown as { window: unknown };
    const previousWindow = global.window;
    global.window = { veraDesktop: {
        loadSessionTags: async () => { loads++; return initial; },
        updateSessionTag: async (id: string, field: string, value: unknown) => {
            calls.push(field);
            if (calls.length === 1) {
                await firstWrite;
                throw new Error("disk full");
            }
            disk = field === "color"
                ? setTagColor(disk, id, value as "green")
                : setTagIcon(disk, id, value as { kind: "emoji"; emoji: string });
            return disk;
        },
    } };
    try {
        setSessionTagColor("crow", "red");
        setSessionTagIcon("crow", { kind: "emoji", emoji: "🦜" });
        setSessionTagColor("crow", "green");
        releaseLoad(disk);
        for (let i = 0; i < 100 && calls.length < 1; i++) await new Promise((resolve) => setTimeout(resolve, 5));
        expect(calls).toEqual(["color"]);
        releaseWrite();
        for (let i = 0; i < 100 && calls.length < 3; i++) await new Promise((resolve) => setTimeout(resolve, 5));
        expect(calls).toEqual(["color", "icon", "color"]);
        expect(loads).toBe(1);
        expect(disk.sessions.sail?.color).toBe("blue");
        expect(disk.sessions.crow).toEqual({ color: "green", icon: { kind: "emoji", emoji: "🦜" } });
        expect(currentToasts().some((toast) => toast.text === "The change could not be saved")).toBe(true);
    } finally {
        global.window = previousWindow;
    }
});
