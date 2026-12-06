import { beforeEach, describe, expect, test } from "bun:test";

import {
    favoriteEntries,
    favoriteKey,
    publishFavoriteEntries,
    resetFavoriteEntries,
    setFavoriteEntry,
    subscribeFavoriteEntries,
} from "../../clients/ui/src/models/favorites.ts";
import type { ModelEntry } from "../../clients/ui/src/models/settings.ts";

function entry(model: string): ModelEntry {
    return {
        provider: "one",
        model,
        label: model,
        available: true,
        hidden: false,
        recommended: false,
        onPareto: false,
        verified: false,
        levels: [],
    };
}

describe("shared favorites", () => {
    beforeEach(() => { resetFavoriteEntries(); });

    test("@core a change in one picker reaches every listener", () => {
        const seen: string[][] = [];
        const unsubscribe = subscribeFavoriteEntries(() => {
            seen.push(favoriteEntries().map(favoriteKey));
        });
        publishFavoriteEntries([entry("alpha")]);
        setFavoriteEntry(entry("beta"), true);
        setFavoriteEntry(entry("alpha"), false);
        unsubscribe();
        setFavoriteEntry(entry("gamma"), false);
        expect(favoriteEntries().map(favoriteKey)).toEqual(["one/beta"]);
        expect(seen).toEqual([["one/alpha"], ["one/alpha", "one/beta"], ["one/beta"]]);
    });

    test("publishing the same favorites does not notify", () => {
        publishFavoriteEntries([entry("alpha")]);
        let calls = 0;
        const unsubscribe = subscribeFavoriteEntries(() => { calls += 1; });
        publishFavoriteEntries([entry("alpha")]);
        expect(calls).toBe(0);
        unsubscribe();
    });
});
