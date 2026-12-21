import { expect, test } from "bun:test";

import { createLinkHold } from "../../clients/desktop/shell/held-link.ts";

function collector(): { links: string[]; onLink: (link: string) => void } {
    const links: string[] = [];
    return { links, onLink: (link) => links.push(link) };
}

test("@core a takeover with no link held delivers nothing", () => {
    const hold = createLinkHold();
    const { links, onLink } = collector();
    hold.takeOver(onLink);
    expect(links).toEqual([]);
});

test("@core a link held before takeover is given on takeover", () => {
    const hold = createLinkHold();
    const { links, onLink } = collector();
    hold.receive("vera://task/mbp-324");
    hold.takeOver(onLink);
    expect(links).toEqual(["vera://task/mbp-324"]);
});

test("@core only the newest of several links before takeover is given", () => {
    const hold = createLinkHold();
    const { links, onLink } = collector();
    hold.receive("vera://task/mbp-1");
    hold.receive("vera://note/second");
    hold.takeOver(onLink);
    expect(links).toEqual(["vera://note/second"]);
});

test("@core links after takeover arrive at once and in order", () => {
    const hold = createLinkHold();
    const { links, onLink } = collector();
    hold.takeOver(onLink);
    hold.receive("vera://task/a");
    hold.receive("vera://chat/b");
    expect(links).toEqual(["vera://task/a", "vera://chat/b"]);
});

test("@core a held link is delivered once and never again", () => {
    const hold = createLinkHold();
    const { links, onLink } = collector();
    hold.receive("vera://task/a");
    hold.takeOver(onLink);
    hold.receive("vera://task/b");
    expect(links).toEqual(["vera://task/a", "vera://task/b"]);
});
