import { expect, test } from "bun:test";
import { wikiDisplays } from "./inline-markup";
import { parseWikiTarget } from "./wiki-target";

test("an empty label resolves but leaves its source visible", () => {
    expect(parseWikiTarget("Crow|")).toMatchObject({ title: "Crow", label: "" });
    expect([...wikiDisplays("[[Crow|]]")]).toEqual([]);
});
