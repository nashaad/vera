import { expect, test } from "bun:test";
import { wikiDisplays } from "../src/inline-markup";
import { parseWikiTarget } from "../src/wiki-target";

test("an empty label resolves but leaves its source visible", () => {
    expect(parseWikiTarget("Crow|")).toMatchObject({ title: "Crow", label: "" });
    expect([...wikiDisplays("[[Crow|]]")]).toEqual([]);
});
