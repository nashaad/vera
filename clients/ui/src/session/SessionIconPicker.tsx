import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { parseSessionIcon, SESSION_TAG_COLORS, type SessionIcon, type SessionTagColor } from "../protocol/session-tags.ts";
import { GlyphIconView } from "./SessionIcon.tsx";
import { SESSION_GLYPH_NAMES } from "./session-glyphs.ts";
import { emojiForTone, supportedEmojiEntries, supportedEnteredEmoji, windowEmojiSupport, type EmojiEntry, type EmojiSupport } from "./session-emoji-support.ts";
import "./SessionIconPicker.css";

interface SessionIconPickerProps {
    anchor: HTMLElement;
    recent: readonly SessionIcon[];
    onPick: (icon: SessionIcon | undefined) => void;
    onClose: () => void;
    label?: string;
}

const CATEGORIES = [
    { name: "People", symbol: "😀", groups: [0, 1, 2] },
    { name: "Nature", symbol: "🌿", groups: [3] },
    { name: "Food", symbol: "🍎", groups: [4] },
    { name: "Activities", symbol: "⚽", groups: [6] },
    { name: "Travel", symbol: "🚗", groups: [5] },
    { name: "Objects", symbol: "💡", groups: [7] },
    { name: "Symbols", symbol: "♥", groups: [8] },
    { name: "Flags", symbol: "⚑", groups: [9] },
] as const;
const PAGE = 120;

export function SessionIconPicker({ anchor, recent, onPick, onClose, label = "Change session icon" }: SessionIconPickerProps) {
    const [tab, setTab] = useState<"emoji" | "glyph">("emoji");
    const [data, setData] = useState<readonly EmojiEntry[]>([]);
    const [support, setSupport] = useState<EmojiSupport>();
    const [failed, setFailed] = useState(false);
    const [query, setQuery] = useState("");
    const [category, setCategory] = useState(0);
    const [tone, setTone] = useState(0);
    const [color, setColor] = useState<SessionTagColor>("blue");
    const [pages, setPages] = useState<Record<number, number>>({});
    const [position, setPosition] = useState({ left: 8, top: 8 });
    const root = useRef<HTMLDivElement>(null);
    const filter = useRef<HTMLInputElement>(null);
    const scroll = useRef<HTMLDivElement>(null);
    const restore = useRef(true);
    const closeRef = useRef(onClose);
    closeRef.current = onClose;

    useEffect(() => {
        let active = true;
        import("emojibase-data/en/data.json").then((module) => {
            if (!active || !root.current) return;
            const entries = module.default as EmojiEntry[];
            setSupport(windowEmojiSupport(entries, getComputedStyle(root.current).font));
            setData(entries);
        }).catch(() => { if (active) setFailed(true); });
        filter.current?.focus();
        return () => { active = false; if (restore.current && anchor.isConnected) anchor.focus(); };
    }, [anchor]);

    useLayoutEffect(() => {
        const place = () => {
            const rect = anchor.getBoundingClientRect();
            const box = root.current?.getBoundingClientRect();
            if (!box) return;
            const left = Math.max(8, Math.min(rect.right + 6, window.innerWidth - box.width - 8));
            const top = Math.max(8, Math.min(rect.top, window.innerHeight - box.height - 8));
            setPosition({ left, top });
        };
        place();
        window.addEventListener("resize", place);
        window.addEventListener("scroll", place, true);
        return () => { window.removeEventListener("resize", place); window.removeEventListener("scroll", place, true); };
    }, [anchor]);

    useEffect(() => {
        const outside = (event: PointerEvent) => {
            if (!root.current?.contains(event.target as Node)) {
                restore.current = false;
                closeRef.current();
            }
        };
        const escape = (event: KeyboardEvent) => {
            if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); closeRef.current(); }
        };
        document.addEventListener("pointerdown", outside, true);
        document.addEventListener("keydown", escape, true);
        return () => { document.removeEventListener("pointerdown", outside, true); document.removeEventListener("keydown", escape, true); };
    }, []);

    const availableEmoji = useMemo(() => support ? supportedEmojiEntries(data, support) : [], [data, support]);
    const matches = useMemo(() => {
        const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
        return availableEmoji.filter((entry) => entry.order !== undefined && entry.group !== undefined &&
            CATEGORIES.some((item) => (item.groups as readonly number[]).includes(entry.group!)) &&
            words.every((word) => `${entry.label} ${(entry.tags ?? []).join(" ")}`.toLowerCase().includes(word)));
    }, [availableEmoji, query]);
    const glyphs = SESSION_GLYPH_NAMES.map((name, glyph) => ({ name, glyph })).filter(({ name }) => name.toLowerCase().includes(query.trim().toLowerCase()));
    const emojiIcon = (entry: EmojiEntry): SessionIcon => ({ kind: "emoji", emoji: support ? emojiForTone(entry, tone, support) : entry.emoji });
    const choose = (icon: SessionIcon | undefined) => { onPick(icon); };
    const shuffle = () => {
        if (tab === "emoji" && matches.length) choose(emojiIcon(matches[Math.floor(Math.random() * matches.length)]!));
        if (tab === "glyph" && glyphs.length) choose({ kind: "glyph", glyph: glyphs[Math.floor(Math.random() * glyphs.length)]!.glyph, color });
    };
    const switchCategory = (index: number) => {
        setCategory(index);
        setQuery("");
        setPages({});
        requestAnimationFrame(() => root.current?.querySelector<HTMLElement>(`[data-category="${index}"]`)?.scrollIntoView({ block: "start" }));
    };
    const navigate = (event: React.KeyboardEvent<HTMLDivElement>) => {
        if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(event.key)) return;
        const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>("button[data-icon]"));
        const current = buttons.indexOf(document.activeElement as HTMLButtonElement);
        if (current < 0) return;
        event.preventDefault();
        const delta = event.key === "ArrowLeft" ? -1 : event.key === "ArrowRight" ? 1 : event.key === "ArrowUp" ? -8 : 8;
        buttons[Math.max(0, Math.min(buttons.length - 1, current + delta))]?.focus();
    };
    const renderIcon = (icon: SessionIcon) => icon.kind === "emoji" ? icon.emoji : <GlyphIconView icon={icon} />;
    const recentItems = recent.slice(0, 24).filter((icon) => icon.kind === tab);
    const enteredEmoji = parseSessionIcon({ kind: "emoji", emoji: query.trim() });
    const directEmoji = enteredEmoji?.kind === "emoji" && support && supportedEnteredEmoji(enteredEmoji.emoji, data, support) ? enteredEmoji : undefined;

    useLayoutEffect(() => {
        const grid = scroll.current;
        if (grid && !grid.querySelector('button[data-icon][tabindex="0"]')) {
            const first = grid.querySelector<HTMLButtonElement>("button[data-icon]");
            if (first) first.tabIndex = 0;
        }
    }, [tab, data, query, recent, pages, color, tone]);

    return createPortal(<div ref={root} className="session-icon-picker" role="dialog" aria-label={label} style={{ left: position.left, top: position.top }}>
        <div className="session-icon-picker-header">
            <div role="tablist" aria-label="Icon type">
                <button type="button" role="tab" aria-selected={tab === "emoji"} onClick={() => { setTab("emoji"); setPages({}); }}>Emoji</button>
                <button type="button" role="tab" aria-selected={tab === "glyph"} onClick={() => { setTab("glyph"); setPages({}); }}>Icons</button>
            </div>
            <button type="button" onClick={() => choose(undefined)}>Remove</button>
        </div>
        <div className="session-icon-picker-controls">
            <input ref={filter} aria-label="Filter icons" placeholder="Filter" value={query} onChange={(event) => { setQuery(event.target.value); setPages({}); }} onKeyDown={(event) => { if (event.key === "ArrowDown") { event.preventDefault(); root.current?.querySelector<HTMLButtonElement>("button[data-icon]")?.focus(); } }} />
            <button type="button" aria-label="Shuffle" title="Shuffle" onClick={shuffle}>⤨</button>
            {tab === "emoji" ? <select aria-label="Skin tone" value={tone} onChange={(event) => setTone(Number(event.target.value))}>
                <option value={0}>Default</option><option value={1}>Light</option><option value={2}>Medium-light</option><option value={3}>Medium</option><option value={4}>Medium-dark</option><option value={5}>Dark</option>
            </select> : <span className="session-icon-picker-color"><span aria-hidden="true" style={{ background: `var(--session-tag-${color})` }} /><select aria-label="Icon color" value={color} onChange={(event) => setColor(event.target.value as SessionTagColor)}>{SESSION_TAG_COLORS.map((item) => <option key={item} value={item}>{item}</option>)}</select></span>}
            {tab === "emoji" && (window.veraDesktop?.platform === "darwin" || window.veraDesktop?.platform === "win32") && <button type="button" aria-label="Open system emoji panel" title="Open system emoji panel" onClick={() => { filter.current?.focus(); window.veraDesktop?.showEmojiPanel(); }}>⌘</button>}
        </div>
        <div className="session-icon-picker-scroll" ref={scroll} onKeyDown={navigate} onFocus={(event) => {
            const target = event.target;
            if (!(target instanceof HTMLButtonElement) || !target.hasAttribute("data-icon")) return;
            const previous = event.currentTarget.querySelector<HTMLButtonElement>('button[data-icon][tabindex="0"]');
            if (previous && previous !== target) previous.tabIndex = -1;
            target.tabIndex = 0;
        }}>
            {recentItems.length > 0 && <section><h3>Recent</h3><div className="session-icon-picker-grid">{recentItems.map((icon, index) => <button type="button" data-icon tabIndex={-1} key={index} aria-label={icon.kind === "emoji" ? `Recent ${icon.emoji}` : `Recent ${SESSION_GLYPH_NAMES[icon.glyph] ?? "icon"}, ${icon.color}`} onClick={() => choose(icon)}>{renderIcon(icon)}</button>)}</div></section>}
            {tab === "emoji" ? <>
                {directEmoji?.kind === "emoji" && <section><h3>Entered emoji</h3><div className="session-icon-picker-grid"><button type="button" data-icon tabIndex={-1} aria-label={`Use ${directEmoji.emoji}`} onClick={() => choose(directEmoji)}>{directEmoji.emoji}</button></div></section>}
                {CATEGORIES.map((item, index) => {
                    const entries = matches.filter((entry) => (item.groups as readonly number[]).includes(entry.group!));
                    const page = pages[index] ?? 0;
                    return <section key={item.name} data-category={index}><h3>{item.name}</h3><div className="session-icon-picker-grid">{entries.slice(page * PAGE, (page + 1) * PAGE).map((entry) => <button type="button" data-icon tabIndex={-1} key={entry.emoji} title={entry.label} aria-label={entry.label} onClick={() => choose(emojiIcon(entry))}>{(emojiIcon(entry) as { emoji: string }).emoji}</button>)}</div>
                        {page > 0 && <button type="button" onClick={() => setPages((value) => ({ ...value, [index]: page - 1 }))}>Previous {item.name}</button>}
                        {(page + 1) * PAGE < entries.length && <button type="button" onClick={() => setPages((value) => ({ ...value, [index]: page + 1 }))}>Next {item.name}</button>}
                    </section>;
                })}
                {failed ? <p>Emoji could not be loaded.</p> : data.length === 0 ? <p>Loading emoji…</p> : null}
            </> : <section><h3>Icons</h3><div className="session-icon-picker-grid">{glyphs.map(({ name, glyph }) => { const icon = { kind: "glyph" as const, glyph, color }; return <button type="button" data-icon tabIndex={-1} key={glyph} aria-label={name} title={name} onClick={() => choose(icon)}><GlyphIconView icon={icon} /></button>; })}</div></section>}
        </div>
        {tab === "emoji" && <div className="session-icon-picker-categories" aria-label="Emoji categories">{CATEGORIES.map((item, index) => <button type="button" key={item.name} aria-label={item.name} title={item.name} aria-pressed={category === index && !query.trim()} onClick={() => switchCategory(index)}>{item.symbol}</button>)}</div>}
    </div>, document.body);
}
