import { expect, test } from "bun:test";

import { toolOfferSession } from "../support/tool-offer-session.ts";

test("the model is offered the same tools in the same order", async () => {
    const session = await toolOfferSession();
    try {
        const names = async (agent?: string) => (await session.offered(agent)).map((tool) => tool.name);
        expect({ none: await names(), reader: await names("reader"), probe: await names("probe") }).toMatchSnapshot();
    } finally {
        await session.close();
    }
});
