import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";

import { ContextMeter } from "../../clients/ui/src/pages/WorkPage.tsx";

test("Work displays a context meter only when the window is known", () => {
    const known = renderToStaticMarkup(<ContextMeter context={{ used: 50_000, window: 200_000 }} />);
    expect(known).toContain("work-context-track");
    expect(known).toContain("25%");
    const unknownWindow = renderToStaticMarkup(<ContextMeter context={{ used: 50_000 }} />);
    expect(unknownWindow).toContain("50K tokens");
    expect(unknownWindow).not.toContain("work-context-track");
    expect(unknownWindow).not.toContain("%");
    expect(renderToStaticMarkup(<ContextMeter context={undefined} />)).toBe("");
});
