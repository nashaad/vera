import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";

import { ArcDesktopProvider } from "../../clients/ui/src/pages/arc/ArcDesktop.tsx";
import { arcTaskTitleFallback } from "../../clients/ui/src/pages/arc/task/ArcTaskTitleContext.ts";
import { LiveTaskPage } from "../../clients/ui/src/pages/arc/task/LiveTaskPage.tsx";
import type { ArcTaskPageSource } from "../../clients/ui/src/pages/arc/types.ts";

const source = {} as ArcTaskPageSource;

test("desktop task title fallback uses the short ID", () => {
    expect(arcTaskTitleFallback("crow/ship/12")).toBe("ship-12");
    expect(arcTaskTitleFallback("ship-12")).toBe("ship-12");
    expect(arcTaskTitleFallback("alias-name")).toBe("alias-name");
});

test("desktop task header uses app tabs and a menu while web keeps its presentation", () => {
    const page = <LiveTaskPage taskId="crow/ship/12" shortId="ship-12" source={source} />;
    const desktop = renderToStaticMarkup(<ArcDesktopProvider>{page}</ArcDesktopProvider>);
    const web = renderToStaticMarkup(page);
    expect(desktop).toContain('class="models-tabs"');
    expect(desktop).toContain('class="models-tab"');
    expect(desktop).toContain('aria-label="Task menu"');
    expect(desktop).toContain('aria-haspopup="menu"');
    expect(desktop).toContain('Tasks / ship-12');
    expect(web).toContain('class="arc-tabs"');
    expect(web).toContain('<details class="arc-task-menu">');
    expect(web).not.toContain('class="models-tabs"');
});
