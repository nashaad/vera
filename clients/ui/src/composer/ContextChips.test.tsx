import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { ContextChips } from "./ContextChips.tsx";

test("composer names the window's device for each platform", () => {
    for (const [platform, label] of [["darwin", "This Mac"], ["win32", "This PC"], ["linux", "This computer"]] as const) {
        const html = renderToStaticMarkup(<ContextChips platform={platform} folder={undefined} branch={undefined} />);
        expect(html).toContain(label);
    }
});
