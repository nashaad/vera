import { expect, test } from "bun:test";

import { currentNewChatModel, publishNewChatModel } from "../../clients/ui/src/composer/newChatModel.ts";

test("New Chat publishes its draft pick and withdraws it when it goes inactive", () => {
    const picks: string[] = [];
    const withdraw = publishNewChatModel({ pick: (choice) => picks.push(`${choice.provider}/${choice.model}`) });
    currentNewChatModel()?.pick({ provider: "one", model: "alpha" });
    expect(picks).toEqual(["one/alpha"]);

    const newer = publishNewChatModel({ pick: () => picks.push("newer") });
    withdraw();
    currentNewChatModel()?.pick({ provider: "one", model: "beta" });
    expect(picks).toEqual(["one/alpha", "newer"]);

    newer();
    expect(currentNewChatModel()).toBeUndefined();
});
