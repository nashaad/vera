import { useCallback, useRef } from "react";

import type { NoticeLink } from "../session/model.ts";
import { useWorkbench } from "../workbench/context.tsx";
import { usePageLinks } from "./PageLinks.tsx";
import { noticePage, noticeTarget } from "./notices.ts";

// What to call for each new link notice of the shown session. Reads the window as it is at the call.
export function useNoticePage(): (link: NoticeLink) => void {
    const workbench = useWorkbench();
    const { pageServer } = usePageLinks();
    const latest = useRef({ workbench, pageServer });
    latest.current = { workbench, pageServer };
    return useCallback((link) => {
        const target = noticeTarget(link, latest.current.pageServer);
        if (target !== undefined) noticePage(latest.current.workbench, target);
    }, []);
}
