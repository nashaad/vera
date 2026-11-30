import type { ReactNode } from "react";
import type { GlyphIcon, SessionIcon as SavedSessionIcon } from "../protocol/session-tags.ts";
import { useSessionTags } from "../state/useSessionTags.ts";
import { generatedSessionGlyph } from "./session-glyphs.ts";

export const SESSION_GLYPH_SHAPES: readonly (readonly [string, string, string])[] = [
    ["M2 2h4v12H2z M10 2h4v12h-4z M1 5h14v2H1z M1 10h14v2H1z", "M5 2h1v12H5z M13 2h1v12h-1z M1 6h14v1H1z M1 11h14v1H1z", "M2 2h3v2H2z M10 2h3v2h-3z M1 5h14v1H1z M1 10h14v1H1z"],
    ["M1 11l1-4 3-3 3-1 3 1 3 3 1 4z", "M1 12h14v2H1z M7 1h2v3H7z", "M3 9l2-3 3-1v2L6 7 5 9z"],
    ["M2 2h12v12H2z", "M4 2h2v12H4z M10 2h2v12h-2z M2 7h12v2H2z", "M2 2h2v1H2z M6 2h4v1H6z M12 2h2v1h-2z M2 3h1v3H2z"],
    ["M8 1l6 7-6 7-6-7z", "M8 3l2 5-2 5-2-5z", "M6 5h2v1H6z"],
    ["M4 3h8l2 9-2 2H4l-2-2z", "M6 1h4v3H6z M6 6h4v5H6z", "M5 4h5v1H5z M4 5h1v5H4z"],
    ["M8 8L3 1l6 2z M8 8l7-5-2 6z M8 8l5 7-6-2z M8 8l-7 5 2-6z", "M8 5l2 1v4l-2 1-2-1V6z", "M3 1l6 2-1 2z M13 10l-2 1 2 4-4-1z"],
    ["M5 5h6l2 9H3z", "M7 1h2v3H7z M1 3l2-1 2 2-1 1z M12 4l2-2 1 1-2 2z", "M5 6h2v1H5z M4 12h2v1H4z"],
    ["M1 1h6v6H1z M9 9h6v6H9z", "M9 1h6v6H9z M1 9h6v6H1z", "M2 2h4v1H2z M10 10h4v1h-4z"],
    ["M1 4l4 3 3-5 3 5 4-3-2 9H3z", "M3 14h10v1H3z", "M4 8h7v1H4z M3 10h1v2H3z"],
    ["M3 2v12h10z", "M5 4v7h6z M2 14h12v1H2z", "M4 4v5l1 1V5z"],
    ["M8 1C4 1 4 5 8 8c4-3 4-7 0-7 M8 15c4 0 4-4 0-7-4 3-4 7 0 7", "M1 8c0 4 4 4 7 0-3-4-7-4-7 0 M15 8c0-4-4-4-7 0 3 4 7 4 7 0", "M7 2h2v1H7z M7 13h2v1H7z"],
    ["M8 1l6 6-6 8-6-8z", "M8 2v12L3 7z", "M9 3l4 4-4 5V9l3-2z"],
    ["M1 14V8l1-3 2-2 4-2 4 2 2 2 1 3v6h-3V8l-1-2-3-1-3 1-1 2v6z", "M6 11h4v3H6z", "M3 6h2v2H3z"],
    ["M2 2h12v12H2z", "M2 5l9 9h3v-2L4 2H2z M8 2l6 6V5l-3-3z M2 9l5 5h3L2 6z", "M3 3h2v2H3z"],
    ["M2 11h2v3H2z M5 8h2v6H5z M8 5h2v9H8z M11 2h2v12h-2z", "M1 14h14v1H1z", "M2 11h1v2H2z M5 8h1v5H5z M8 5h1v8H8z M11 2h1v11h-1z"],
    ["M8 1l7 7-7 7-7-7z", "M8 4l4 4-4 4-4-4z", "M6 4h2v1H6z"],
    ["M2 2h5v5H2z M5 6h5v5H5z M9 10h5v5H9z", "M9 2h5v5H9z M2 10h5v5H2z", "M2 2h4v1H2z M5 6h4v1H5z M9 10h4v1H9z"],
    ["M6 1h4v5h5v4h-5v5H6v-5H1V6h5z", "M6 6h4v4H6z", "M6 2h1v3H6z M2 6h3v1H2z"],
    ["M8 8C1 7 2 1 5 2c2 0 3 3 3 6 M8 8c1-7 7-6 6-3 0 2-3 3-6 3", "M8 8c7 1 6 7 3 6-2 0-3-3-3-6 M8 8c-1 7-7 6-6 3 0-2 3-3 6-3", "M4 3h1v1H4z M11 4h1v1h-1z"],
    ["M7 1h2v14H7z M1 7h14v2H1z", "M2 3l1-1 11 11-1 1z M13 2l1 1L3 14l-1-1z", "M7 1h1v5H7z M1 7h5v1H1z"],
    ["M1 6h14v3H1z M2 9h3v5H2z M11 9h3v5h-3z", "M6 9h4v5H6z M3 3h10v2H3z", "M2 6h12v1H2z M3 3h10v1H3z"],
    ["M8 1l7 13H1z", "M8 5l4 7H4z", "M6 6h2v1H6z"],
    ["M1 4q3-3 7 0t7 0v3q-3 3-7 0T1 7z", "M1 10q3-3 7 0t7 0v3q-3 3-7 0t-7 0z", "M3 4h3v1H3z M3 10h3v1H3z"],
    ["M2 2h12v12H2z", "M5 5h6v9H5z M6 6h4v6H6z", "M3 3h10v1H3z M3 4h1v9H3z"],
    ["M8 1l2 5 5 .4-4 3 1.4 5L8 11.5 3.6 14.4 5 9.4l-4-3L6 6z", "M8 5l1 2 2 .2-1.5 1.5.5 2L8 9.5l-2 1.2.5-2L5 7.2 7 7z", "M7 4h2v1H7z"],
    ["M1 12h4V9h4V6h4V3h2v11H1z", "M1 14h14v1H1z", "M1 12h4v1H1z M5 9h4v1H5z M9 6h4v1H9z"],
    ["M1 1h14v14H1z", "M3 3h4v4H3z M9 3h4v4H9z M3 9h4v4H3z M9 9h4v4H9z", "M2 2h12v1H2z M2 3h1v10H2z"],
    ["M2 1h12v8l-6 6-6-6z", "M5 2h6v6L8 11 5 8z", "M3 2h1v6l4 5v1L3 9z"],
    ["M7 1h2v10H7z M2 8h3l1 2 2 1 2-1 1-2h3l-1 3-2 2-3 1-3-1-2-2z", "M5 3h6v2H5z", "M7 1h1v10L6 10l-1-2H3l1 2 2 2h2z"],
    ["M8 14L1 5q4-4 7 2 3-6 7-2z", "M8 7v7L3 5z", "M4 6h2v1H4z"],
    ["M8 1l2 4 4-2-1 4 3 1-3 2 1 4-4-2-2 3-2-3-4 2 1-4-3-2 3-1-1-4 4 2z", "M8 5l2 1v4l-2 1-2-1V6z", "M7 4h1v1H7z M3 8h2v1H3z"],
    ["M1 13l5-9 3 5 2-3 4 7z", "M5 6l1-2 2 3H6z M10 8l1-2 2 3h-2z", "M4 10h2v1H4z M10 10h2v1h-2z"],
    ["M1 1h4v4H1z M6 1h4v4H6z M11 1h4v4h-4z M1 11h4v4H1z M6 11h4v4H6z M11 11h4v4h-4z", "M1 6h4v4H1z M6 6h4v4H6z M11 6h4v4h-4z", "M1 1h3v1H1z M6 1h3v1H6z M11 1h3v1h-3z M1 11h3v1H1z M6 11h3v1H6z M11 11h3v1h-3z"],
    ["M3 1h10v3L9 8l4 4v3H3v-3l4-4-4-4z", "M5 3h6L8 6z M5 13h6l-3-3z", "M4 2h8v1H4z M4 12h1v2H4z"],
    ["M3 1c0 5 7 6 7 10 0 2-2 3-4 4h4c2-1 3-3 3-4C13 6 6 5 6 1z", "M10 1c0 5-7 6-7 10 0 2 2 3 4 4H3c-2-1-3-3-3-4C0 6 7 5 7 1z", "M4 1h1v2H4z"],
    ["M1 3h5l5 5-5 5H1l5-5z", "M8 3h3l5 5-5 5H8l5-5z", "M3 4h2v1H3z M10 4h1v1h-1z"],
    ["M1 5h3l1 2 1 1 2 1 2-1 1-1 1-2h3l-1 3-2 3-4 1-4-1-2-3z", "M3 13h10v2H3z M7 2h2v4H7z", "M2 5h2l1 2 2 2-2-1-2-2z"],
    ["M7 7C3 7 1 5 1 2c4 0 6 2 6 5 M9 7c4 0 6-2 6-5-4 0-6 2-6 5", "M7 7h2v8H7z M4 13h8v2H4z", "M2 3c2 0 4 1 5 3L4 5z"],
    ["M8 1l7 13H1z", "M8 1v13h7z", "M6 6h2v1H6z"],
    ["M1 2h14v3H1z M1 7h14v3H1z M1 12h14v3H1z", "M3 1h3v14H3z M10 1h3v14h-3z", "M1 2h2v1H1z M6 2h4v1H6z M13 2h2v1h-2z M1 7h2v1H1z M5 7h5v1H5z M13 7h2v1h-2z M1 12h2v1H1z M6 12h4v1H6z"],
    ["M5 5h6v6H5z M1 1h3v3H1z M12 12h3v3h-3z", "M10 1h5v3h-5z M1 12h5v3H1z M3 4l2-2 9 9-2 2z", "M5 5h5v1H5z M1 1h3v1H1z M10 1h5v1h-5z M1 12h5v1H1z"],
    ["M1 2h14v3H1z M1 7h14v3H1z M1 12h14v3H1z", "M3 1h2v5H3z M11 6h2v5h-2z M5 11h2v5H5z", "M1 2h2v1H1z M5 2h10v1H5z M1 7h10v1H1z M2 12h3v1H2z M7 12h7v1H7z"],
    ["M7 1h2l1 5 5 1v2l-5 1-1 5H7l-1-5-5-1V7l5-1z", "M6 6h4v4H6z", "M7 2h1v3H7z M2 7h3v1H2z"],
    ["M2 2h3v12H2z M7 2h3v12H7z M12 2h3v12h-3z", "M1 5h15v2H1z M1 10h15v2H1z", "M2 2h2v1H2z M7 2h2v1H7z M12 2h2v1h-2z"],
];

export function GlyphIconView({ icon, className }: { readonly icon: GlyphIcon; readonly className?: string }) {
    const paths = SESSION_GLYPH_SHAPES[icon.glyph];
    if (paths === undefined) return null;
    return <svg className={className} viewBox="0 0 16 16" aria-hidden="true" data-session-icon="glyph" data-glyph={icon.glyph} data-color={icon.color}>
        <path d={paths[0]} fill={`var(--session-glyph-${icon.color}-primary, var(--vera-link))`} />
        <path d={paths[1]} fill={`var(--session-glyph-${icon.color}-secondary, var(--vera-accent))`} />
        <path d={paths[2]} fill={`var(--session-glyph-${icon.color}-highlight, var(--vera-link))`} />
    </svg>;
}

export function SessionIcon({ sessionId, subagent, icon: chosen, className }: {
    readonly sessionId: string;
    readonly subagent: boolean;
    readonly icon?: SavedSessionIcon;
    readonly className?: string;
}) {
    const icon = chosen ?? (subagent ? generatedSessionGlyph(sessionId) : undefined);
    if (icon === undefined) return null;
    if (icon.kind === "glyph") return <GlyphIconView icon={icon} className={className} />;
    return <span className={className} aria-hidden="true" data-session-icon="emoji" data-emoji={icon.emoji}>{icon.emoji}</span>;
}

export function SessionIconView({ sessionId, subagent, className, fallback = null }: {
    readonly sessionId: string;
    readonly subagent: boolean;
    readonly className?: string;
    readonly fallback?: ReactNode;
}) {
    const tags = useSessionTags();
    if (typeof window === "undefined" || window.veraDesktop === undefined) return fallback;
    const icon = Object.hasOwn(tags.sessions, sessionId) ? tags.sessions[sessionId]?.icon : undefined;
    return <SessionIcon sessionId={sessionId} subagent={subagent} icon={icon} className={className} />;
}
