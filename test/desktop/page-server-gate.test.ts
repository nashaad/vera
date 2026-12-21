import { expect, test } from "bun:test";
import { PageServerGate } from "../../clients/desktop/src/page-server-gate.ts";

interface Frame {
    readonly detached: boolean;
    readonly url: string;
    readonly processId: number;
    readonly routingId: number;
    readonly parent: Frame | null;
}

function root(): Frame { return { detached: false, url: "file:///index.html", processId: 1, routingId: 1, parent: null }; }
function frame(routingId: number, parent: Frame): Frame {
    return { detached: false, url: "http://localhost:123/x/ext/page?note=1", processId: 1, routingId, parent };
}
const pages = ["/x/ext/page"];

test("@core offline requests fail closed including nested and unattributed requests", () => {
    const gate = new PageServerGate();
    const main = root();
    const child = frame(2, main);
    const nested = frame(3, child);
    expect(gate.blocks(main, main, [main, child, nested])).toBe(false);
    expect(gate.blocks(nested, main, [main, child, nested])).toBe(true);
    expect(gate.blocks(null, main, [main, child, nested])).toBe(true);
});

test("@core discovery restores matching pages and quarantines mismatched frames", () => {
    const gate = new PageServerGate();
    const main = root();
    const old = frame(2, main);
    gate.restore("home", "http://localhost:123/", pages);
    gate.suspend([old]);
    gate.restore("home", "http://localhost:123/", pages);
    expect(gate.blocks(old, main, [main, old])).toBe(false);
    gate.suspend([old]);
    gate.restore("other", "http://localhost:123/", pages);
    const fresh = frame(3, main);
    expect(gate.blocks(old, main, [main, old, fresh])).toBe(true);
    expect(gate.blocks(fresh, main, [main, old, fresh])).toBe(false);
    expect(gate.blocks(null, main, [main, old, fresh])).toBe(true);
    expect(gate.blocks(null, main, [main, fresh])).toBe(false);
});

test("@core incomplete discovery keeps retained pages blocked until it succeeds", () => {
    const gate = new PageServerGate();
    const main = root();
    const old = frame(2, main);
    expect(gate.restore("home", "http://localhost:123/", [], false)).toBe(true);
    gate.suspend([old]);
    expect(gate.restore("home", "http://localhost:123/", [], false)).toBe(false);
    expect(gate.blocks(old, main, [main, old])).toBe(true);
    expect(gate.blocks(null, main, [main, old])).toBe(true);
    expect(gate.restore("home", "http://localhost:123/", pages)).toBe(true);
    expect(gate.blocks(old, main, [main, old])).toBe(false);
});

test("@core a changed page server port leaves the old page blocked", () => {
    const gate = new PageServerGate();
    const main = root();
    const old = frame(2, main);
    gate.restore("home", "http://localhost:123/", pages);
    gate.suspend([old]);
    gate.restore("home", "http://localhost:124/", pages);
    const fresh = frame(3, main);
    expect(gate.blocks(old, main, [main, old, fresh])).toBe(true);
    expect(gate.blocks(fresh, main, [main, old, fresh])).toBe(false);
    expect(gate.blocks(null, main, [main, old, fresh])).toBe(true);
});

test("failed frame enumeration stays closed after discovery", () => {
    const gate = new PageServerGate();
    const main = root();
    const fresh = frame(2, main);
    gate.suspend(undefined);
    gate.restore("home", "http://localhost:123/", pages);
    expect(gate.blocks(fresh, main, [main, fresh])).toBe(true);
    expect(gate.blocks(null, main, [main, fresh])).toBe(true);
});

test("@core removed pages stay blocked on the same home and origin", () => {
    const gate = new PageServerGate();
    const main = root();
    const old = frame(2, main);
    gate.restore("home", "http://localhost:123/", pages);
    gate.suspend([old]);
    gate.restore("home", "http://localhost:123/", []);
    expect(gate.blocks(old, main, [main, old])).toBe(true);
});
