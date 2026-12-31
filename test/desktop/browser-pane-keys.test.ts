import { expect, mock, test } from "bun:test";
import { EventEmitter } from "node:events";

import { ELECTRON_EXPORTS } from "../support/electron-exports.ts";

function fakeContents(): EventEmitter & { setWindowOpenHandler(): void; isFocused(): boolean; close(): void } {
    return Object.assign(new EventEmitter(), { setWindowOpenHandler: () => {}, isFocused: () => true, close: () => {} });
}

class WebContentsView {
    readonly webContents = fakeContents();
    setBounds(): void {}
    setVisible(): void {}
}

mock.module("electron", () => ({
    ...ELECTRON_EXPORTS,
    WebContentsView,
    session: {
        fromPartition: () => ({
            webRequest: { onBeforeRequest: () => {} },
            setPermissionCheckHandler: () => {},
            setPermissionRequestHandler: () => {},
            on: () => {},
        }),
    },
}));

const { BrowserPane } = await import("../../clients/desktop/src/browser/pane.ts");

test("@core a web page passes back and forward keys to the app", () => {
    const sent: string[] = [];
    const window = { contentView: { addChildView: () => {}, removeChildView: () => {} } };
    let contents: EventEmitter | undefined;
    const pane = new BrowserPane(window as never, undefined, (command) => { sent.push(command); }, (target) => {
        contents = target as unknown as EventEmitter;
    });
    pane.open();
    pane.layout({ x: 0, y: 0, width: 100, height: 100 });
    const primary = process.platform === "darwin" ? { meta: true, control: false } : { meta: false, control: true };
    for (const key of ["[", "]"]) {
        const code = key === "[" ? "BracketLeft" : "BracketRight";
        contents!.emit("before-input-event", { preventDefault: () => {} }, { type: "keyDown", key, code, shift: true, alt: false, ...primary });
    }
    expect(sent).toEqual(["go.back", "go.forward"]);
});

test("@core a web page passes close tab to the app", () => {
    const sent: string[] = [];
    const window = { contentView: { addChildView: () => {}, removeChildView: () => {} } };
    let contents: EventEmitter | undefined;
    const pane = new BrowserPane(window as never, undefined, (command) => { sent.push(command); }, (target) => {
        contents = target as unknown as EventEmitter;
    });
    pane.open();
    pane.layout({ x: 0, y: 0, width: 100, height: 100 });
    const primary = process.platform === "darwin" ? { meta: true, control: false } : { meta: false, control: true };
    contents!.emit("before-input-event", { preventDefault: () => {} }, { type: "keyDown", key: "w", code: "KeyW", shift: false, alt: false, ...primary });
    expect(sent).toEqual(["layout.closeTab.native"]);
});

function shownPage(): {
    readonly send: (input: object) => boolean;
    readonly commands: string[];
    readonly held: boolean[];
} {
    const commands: string[] = [];
    const held: boolean[] = [];
    const window = { contentView: { addChildView: () => {}, removeChildView: () => {} } };
    let contents: EventEmitter | undefined;
    const pane = new BrowserPane(window as never, undefined, (command) => { commands.push(command); }, (target) => {
        contents = target as unknown as EventEmitter;
    }, (down) => { held.push(down); });
    pane.open();
    pane.layout({ x: 0, y: 0, width: 100, height: 100 });
    const send = (input: object): boolean => {
        let prevented = false;
        contents!.emit("before-input-event", { preventDefault: () => { prevented = true; } }, input);
        return prevented;
    };
    return { send, commands, held };
}

test("@core a web page reports the primary modifier going down and up", () => {
    const { send, held } = shownPage();
    const name = process.platform === "darwin" ? "Meta" : "Control";
    expect(send({ type: "keyDown", key: name, code: `${name}Left` })).toBe(false);
    send({ type: "keyUp", key: name, code: `${name}Left` });
    send({ type: "keyDown", key: "Shift", code: "ShiftLeft" });
    expect(held).toEqual([true, false]);
});

test("@core a web page passes Cmd/Ctrl+1..9 to the app", () => {
    const { send, commands } = shownPage();
    const primary = process.platform === "darwin" ? { meta: true, control: false } : { meta: false, control: true };
    for (const digit of [1, 9]) {
        expect(send({ type: "keyDown", key: String(digit), code: `Digit${digit}`, shift: false, alt: false, ...primary })).toBe(true);
    }
    expect(commands).toEqual(["go.session.1", "go.session.9"]);
});

// A page that left the window would otherwise keep the keyboard, and Cmd's release would be heard nowhere.
test("@core closing the page that has the keyboard hands it to the window", () => {
    let focused = 0;
    const window = {
        contentView: { addChildView: () => {}, removeChildView: () => {} },
        webContents: { focus: () => { focused += 1; } },
    };
    const pane = new BrowserPane(window as never);
    const id = pane.open()!;
    pane.layout({ x: 0, y: 0, width: 100, height: 100 });
    pane.close(id);
    expect(focused).toBe(1);
});
