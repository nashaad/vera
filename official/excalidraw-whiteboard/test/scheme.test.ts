import { afterEach, describe, expect, test } from "bun:test";
import { readScheme, watchScheme } from "../browser/scheme";

type Fake = { attrs: Map<string, string>; style: { colorScheme: string }; computed: string };

function fakeRoot(init: Partial<Fake> = {}): HTMLElement & Fake {
  const attrs = init.attrs ?? new Map<string, string>();
  const root = {
    attrs,
    style: init.style ?? { colorScheme: "" },
    computed: init.computed ?? "normal",
    getAttribute: (name: string) => attrs.get(name) ?? null,
    setAttribute: (name: string, value: string) => void attrs.set(name, value),
  };
  return root as unknown as HTMLElement & Fake;
}

let observed: (() => void) | undefined;
let systemChange: (() => void) | undefined;
let systemDark = false;
const globals = globalThis as Record<string, unknown>;

function install(root: HTMLElement & Fake) {
  globals.getComputedStyle = () => ({ colorScheme: root.computed });
  globals.matchMedia = () => ({
    get matches() {
      return systemDark;
    },
    addEventListener: (_: string, listener: () => void) => void (systemChange = listener),
    removeEventListener: () => void (systemChange = undefined),
  });
  globals.MutationObserver = class {
    constructor(callback: () => void) {
      observed = callback;
    }
    observe() {}
    disconnect() {
      observed = undefined;
    }
  };
}

afterEach(() => {
  systemDark = false;
  observed = undefined;
  systemChange = undefined;
});

describe("board color scheme", () => {
  test("the shell's scheme wins over the system's", () => {
    expect(readScheme(fakeRoot({ attrs: new Map([["data-color-scheme", "dark"]]) }), false)).toBe("dark");
    expect(readScheme(fakeRoot({ style: { colorScheme: "light" } }), true)).toBe("light");
    install(fakeRoot({ computed: "dark" }));
    expect(readScheme(fakeRoot({ computed: "dark" }), false)).toBe("dark");
  });

  test("it falls back to the system scheme when the page declares none", () => {
    install(fakeRoot());
    expect(readScheme(fakeRoot(), true)).toBe("dark");
    expect(readScheme(fakeRoot(), false)).toBe("light");
  });

  test("a scheme change while mounted is followed, and stopping detaches", () => {
    const root = fakeRoot();
    install(root);
    const seen: string[] = [];
    const stop = watchScheme(root, (scheme) => seen.push(scheme));
    expect(seen).toEqual(["light"]);
    root.style.colorScheme = "dark";
    observed?.();
    expect(seen).toEqual(["light", "dark"]);
    expect(root.getAttribute("data-board-scheme")).toBe("dark");
    root.style.colorScheme = "";
    systemDark = true;
    systemChange?.();
    expect(seen.at(-1)).toBe("dark");
    stop();
    expect(observed).toBeUndefined();
  });
});
