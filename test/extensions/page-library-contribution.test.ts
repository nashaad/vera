import { expect, test } from "bun:test";

import { parseExtensionContributions } from "../../src/extensions/contributions.ts";

const page = { id: "plans", label: "Plans", server: "page-server.ts", browser: "page.ts" };

function parse(entry: Record<string, unknown>) {
    return parseExtensionContributions({ pages: [{ ...page, ...entry }] }, "acme.shelf").pages[0];
}

test("a library page keeps its items route and its new action", () => {
    const parsed = parse({
        place: "library",
        library: { items: "library-items", new: { label: " Drawing ", query: { new: "1" } } },
    });
    expect(parsed?.library).toEqual({ items: "library-items", new: { label: "Drawing", query: { new: "1" } } });
});

test("a new action without a query gets an empty query", () => {
    expect(parse({ place: "library", library: { new: { label: "Note" } } })?.library)
        .toEqual({ new: { label: "Note", query: {} } });
});

test("a library object needs place library", () => {
    expect(() => parse({ library: { items: "library-items" } }))
        .toThrow('page "plans" library needs place library');
});

test("library items must be a route name inside the api path", () => {
    for (const items of ["", "../secret", "/absolute", 42, "has space"]) {
        expect(() => parse({ place: "library", library: { items } })).toThrow('page "plans" library.items must be a route name');
    }
});

test("a new action label is 1 to 40 characters once trimmed", () => {
    for (const label of ["", "   ", "x".repeat(41), 7]) {
        expect(() => parse({ place: "library", library: { new: { label, query: {} } } }))
            .toThrow('page "plans" library.new needs a label of 1 to 40 characters');
    }
});

test("a new action query holds string values only", () => {
    expect(() => parse({ place: "library", library: { new: { label: "Drawing", query: { board: 3 } } } }))
        .toThrow('page "plans" library.new.query must be an object of string values');
    expect(() => parse({ place: "library", library: { new: { label: "Drawing", query: "new=1" } } }))
        .toThrow('page "plans" library.new.query must be an object of string values');
});

test("a new action query takes at most 8 keys", () => {
    const eight = Object.fromEntries(Array.from({ length: 8 }, (_, index) => [`k${index}`, "v"]));
    expect(parse({ place: "library", library: { new: { label: "Drawing", query: eight } } })?.library?.new?.query)
        .toEqual(eight);
    const nine = { ...eight, k8: "v" };
    expect(() => parse({ place: "library", library: { new: { label: "Drawing", query: nine } } }))
        .toThrow('page "plans" library.new.query takes at most 8 keys');
});

test("unknown library fields are refused by name", () => {
    expect(() => parse({ place: "library", library: { items: "library-items", sort: "name" } }))
        .toThrow('page "plans" library has an unknown field "sort"');
    expect(() => parse({ place: "library", library: { new: { label: "Drawing", icon: "pen" } } }))
        .toThrow('page "plans" library.new has an unknown field "icon"');
});

test("a library value that is not an object is refused", () => {
    expect(() => parse({ place: "library", library: "library-items" }))
        .toThrow('page "plans" library must be an object');
});

test("a library page may name its delete and star routes", () => {
    expect(parse({ place: "library", library: { items: "items", delete: "delete", star: "star" } })?.library)
        .toEqual({ items: "items", delete: "delete", star: "star" });
});

test("delete and star must be route names inside the api path", () => {
    for (const field of ["delete", "star"]) {
        for (const route of ["", "../secret", "/absolute", 7]) {
            expect(() => parse({ place: "library", library: { [field]: route } }))
                .toThrow(`page "plans" library.${field} must be a route name`);
        }
    }
});

test("library still refuses unknown fields by name next to delete and star", () => {
    expect(() => parse({ place: "library", library: { star: "star", pin: "pin" } }))
        .toThrow('page "plans" library has an unknown field "pin"');
});
