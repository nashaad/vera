import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { selectedVeraHome } from "../profile-paths.ts";
import { windowsListenerClaimPath } from "./server.ts";

describe("Windows listener claim homes", () => {
    test("host and workers use their explicit home rather than the selected home", () => {
        const homeA = join("/", "caller-home-a");
        const homeB = join("/", "caller-home-b");
        expect(windowsListenerClaimPath(homeA)).toBe(join(homeA, "runtime", "host.sock.starting"));
        expect(windowsListenerClaimPath(homeB)).toBe(join(homeB, "runtime", "host.sock.starting"));
        expect(windowsListenerClaimPath(homeA, 0)).toBe(join(homeA, "runtime", "w0.sock.starting"));
        expect(windowsListenerClaimPath(homeB, 0)).toBe(join(homeB, "runtime", "w0.sock.starting"));
        expect(windowsListenerClaimPath(homeA, 2)).toBe(join(homeA, "runtime", "w2.sock.starting"));
    });

    test("missing home retains the selected home fallback", () => {
        const home = selectedVeraHome();
        expect(windowsListenerClaimPath(undefined)).toBe(join(home, "runtime", "host.sock.starting"));
        expect(windowsListenerClaimPath(undefined, 0)).toBe(join(home, "runtime", "w0.sock.starting"));
    });
});
