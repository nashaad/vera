import { createElement, useEffect, useRef, useState, type ReactElement } from "react";

import { parsePreviewSvg, type PreviewNode } from "../pagepane/preview-svg.ts";
import type { DesktopBridge } from "../protocol/bridge.ts";

// The drawing's page. Its preview is built only while the page is within one screen of the visible area.
export function DrawingSheet({ previewPath }: { readonly previewPath: string }) {
    const sheet = useRef<HTMLSpanElement>(null);
    const [near, setNear] = useState(typeof IntersectionObserver === "undefined");
    useEffect(() => {
        const element = sheet.current;
        if (element === null || typeof IntersectionObserver === "undefined") return;
        const observer = new IntersectionObserver((entries) => setNear(entries.some((entry) => entry.isIntersecting)), { rootMargin: "100% 0% 100% 0%" });
        observer.observe(element);
        return () => observer.disconnect();
    }, []);
    return (
        <span ref={sheet} className="library-sheet library-sheet-drawing">
            {near ? <PreviewDrawing previewPath={previewPath} /> : null}
        </span>
    );
}

function PreviewDrawing({ previewPath }: { readonly previewPath: string }) {
    const [shapes, setShapes] = useState<PreviewNode | undefined>(undefined);
    useEffect(() => {
        let cancelled = false;
        void (window.veraDesktop as DesktopBridge).readLibraryPreview(previewPath).then((text) => {
            if (!cancelled && text !== undefined) setShapes(parsePreviewSvg(text));
        }).catch(() => undefined);
        return () => { cancelled = true; };
    }, [previewPath]);
    return shapes === undefined ? null : <span className="library-inline" data-library-preview="image">{shapeElement(shapes, "0")}</span>;
}

function shapeElement(node: PreviewNode, key: string): ReactElement {
    return createElement(node.name, { ...node.props, key }, node.children.map((child, index) => shapeElement(child, `${key}.${index}`)));
}
