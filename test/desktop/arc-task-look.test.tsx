import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";

import { ArcDesktopProvider } from "../../clients/ui/src/pages/arc/ArcDesktop.tsx";
import { TaskActivity } from "../../clients/ui/src/pages/arc/task/TaskActivity.tsx";
import { TaskBodyEditor } from "../../clients/ui/src/pages/arc/TaskBodyEditor.tsx";
import type { ArcTaskPageSource } from "../../clients/ui/src/pages/arc/types.ts";

const source = {} as ArcTaskPageSource;

test("desktop activity uses a picker while web keeps its select", () => {
    const activity = <TaskActivity taskId="crow/ship/12" source={source} />;
    const desktop = renderToStaticMarkup(<ArcDesktopProvider>{activity}</ArcDesktopProvider>);
    const web = renderToStaticMarkup(activity);
    expect(desktop).toContain('aria-label="Comment kind"');
    expect(desktop).toContain('class="ghost-btn arc-picker-trigger"');
    expect(web).toContain('<select aria-label="Comment kind"');
});

test("desktop opens the body in read mode and web retains its editor", () => {
    const editor = <TaskBodyEditor taskId="crow/ship/12" body="Map" bodyVersion={1} />;
    const desktop = renderToStaticMarkup(<ArcDesktopProvider>{editor}</ArcDesktopProvider>);
    const web = renderToStaticMarkup(editor);
    expect(desktop).toContain("<p>Map</p>");
    expect(desktop).not.toContain("<textarea");
    expect(web).toContain('<button type="button" disabled="">Save</button>');
});
