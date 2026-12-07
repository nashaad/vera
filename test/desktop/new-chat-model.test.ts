import { expect, test } from "bun:test";

import { currentNewChatModel, publishNewChatModel } from "../../clients/ui/src/composer/newChatModel.ts";
import type { ModelChoice } from "../../clients/ui/src/models/settings.ts";

const home = { kind: "home" } as const;

test("New Chat publishes its draft pick and withdraws it when it goes inactive", () => {
    const picks: string[] = [];
    const withdraw = publishNewChatModel({ route: home, pick: (choice) => picks.push(`${choice.provider}/${choice.model}`) });
    currentNewChatModel()?.pick({ provider: "one", model: "alpha" });
    expect(picks).toEqual(["one/alpha"]);

    const newer = publishNewChatModel({ route: home, pick: () => picks.push("newer") });
    withdraw();
    currentNewChatModel()?.pick({ provider: "one", model: "beta" });
    expect(picks).toEqual(["one/alpha", "newer"]);

    newer();
    expect(currentNewChatModel()).toBeUndefined();
});

test("@core a composer that stays mounted keeps publishing after a newer one withdraws", () => {
    const picks: string[] = [];
    const first = { route: home, pick: (choice: ModelChoice) => picks.push(`first:${choice.provider}/${choice.model}`) };
    const second = { route: home, pick: (choice: ModelChoice) => picks.push(`second:${choice.provider}/${choice.model}`) };
    const third = { route: home, pick: (choice: ModelChoice) => picks.push(`third:${choice.provider}/${choice.model}`) };
    const withdrawFirst = publishNewChatModel(first);
    const withdrawSecond = publishNewChatModel(second);
    const withdrawThird = publishNewChatModel(third);
    expect(currentNewChatModel()).toBe(third);

    withdrawThird();
    expect(currentNewChatModel()).toBe(second);
    currentNewChatModel()?.pick({ provider: "one", model: "alpha" });

    withdrawSecond();
    expect(currentNewChatModel()).toBe(first);
    currentNewChatModel()?.pick({ provider: "one", model: "beta" });

    withdrawFirst();
    expect(currentNewChatModel()).toBeUndefined();
    expect(picks).toEqual(["second:one/alpha", "first:one/beta"]);
});
