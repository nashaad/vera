import {
    BoxRenderable,
    MarkdownRenderable,
    ScrollBoxRenderable,
    TextAttributes,
    TextRenderable,
    type CliRenderer,
    type MouseEvent,
    type Renderable,
    type SyntaxStyle,
} from "@opentui/core";
import { setTextContent } from "./text-content.ts";
import { createTuiRightPaneTabs } from "./right-pane-tabs.ts";

export const MIN_SIDEBAR_WIDTH = 20;
export const MIN_TRANSCRIPT_WIDTH = 30;
export const DEFAULT_SIDEBAR_WIDTH = 44;
const DIVIDER_WIDTH = 1;
const PANE_HEADER_GAP = 1;

export const MIN_SPLIT_WIDTH = MIN_SIDEBAR_WIDTH + MIN_TRANSCRIPT_WIDTH
    + DIVIDER_WIDTH;

export interface TuiSidebarTheme {
    readonly handle: string;
    readonly handleActive: string;
    readonly muted: string;
    readonly text: string;
    readonly focus: string;
    readonly inactive: string;
}

export interface TuiSidebarTab {
    readonly id: string;
    readonly title: string;
    readonly kind: "chat" | "document" | "image";
    readonly attention?: boolean;
}

export interface TuiSidebarOptions {
    readonly renderer: CliRenderer;
    readonly transcript: Renderable;
    readonly homeSurface?: Renderable;
    readonly mainNotice?: Renderable;
    readonly onSelectTab?: (id: string) => void;
    readonly onCloseTab?: (id: string) => void;
    readonly onAddTab?: () => void;
    readonly onBack?: () => void;
    readonly onHide?: () => void;
    readonly onPanelClick?: () => void;
    readonly onPanelRelease?: () => void;
    readonly onComposerFocus?: () => void;
    readonly theme: TuiSidebarTheme;
    readonly syntaxStyle: SyntaxStyle;
    readonly onHeaderClick?: () => void;
    readonly onMainHeaderClick?: () => void;
    readonly initialWidth?: number;
    readonly onWidthChanged?: (columns: number) => void;
    readonly onLayoutChanged?: () => void;
}

export interface TuiSidebarBlock {
    readonly node: Renderable;
    readonly speaker: string;
}

export interface TuiSidebar {
    readonly body: BoxRenderable;
    readonly content: ScrollBoxRenderable;
    blocks(): readonly TuiSidebarBlock[];
    headers(): readonly TextRenderable[];
    isOpen(): boolean;
    isShown(): boolean;
    layout(): "main" | "split" | "sidebar";
    cycleLayout(): "main" | "split" | "sidebar";
    setFocused(focused: boolean): void;
    setDocumentFocused(focused: boolean): void;
    setComposerStatus(text: string): void;
    setComposer(composer: Renderable | undefined): void;
    setPicker(picker: Renderable | undefined): void;
    /** Shown over the side composer while that composer is shown. */
    setComposerImages?(images: Renderable): void;
    pickerBounds(): { x: number; y: number; width: number; height: number };
    /** `above` rows sit directly over the composer in the main column. */
    setMainComposer(composer: Renderable, above?: readonly Renderable[]): void;
    isFocused(): boolean;
    setTabs(tabs: readonly TuiSidebarTab[], selectedId: string | undefined): void;
    setHeader(text: string | undefined): void;
    setMainHeader(text: string | undefined): void;
    open(): void;
    close(): void;
    append(label: string, text: string, speaker?: string): void;
    replace(blocks: readonly {
        readonly label: string;
        readonly text: string;
        readonly speaker?: string;
    }[]): void;
    replaceRendered(blocks: readonly TuiSidebarBlock[]): void;
    setTranscriptBlocks(blocks: readonly TuiSidebarBlock[] | undefined): void;
    clear(): void;
    setTheme(theme: TuiSidebarTheme, syntaxStyle: SyntaxStyle): void;
    refit(): void;
    isFollowing(): boolean;
    scrollToBottom(): void;
    bounds(): { x: number; y: number; width: number; height: number };
    width(): number;
}

export function createTuiSidebar(options: TuiSidebarOptions): TuiSidebar {
    const { renderer } = options;
    let theme = options.theme;
    let syntaxStyle = options.syntaxStyle;
    let width = clampSidebarWidth(
        options.initialWidth ?? DEFAULT_SIDEBAR_WIDTH,
        renderer.terminalWidth,
    );
    let open = false;
    let layout: "main" | "split" | "sidebar" = "split";
    let focused = false;
    let documentFocused = false;
    let headerText: string | undefined;
    let mainHeaderText: string | undefined;
    let blocks = 0;
    const appended: TuiSidebarBlock[] = [];
    const painted: { label: TextRenderable; text: MarkdownRenderable }[] = [];

    let dragging = false;
    let tabs: readonly TuiSidebarTab[] = [];
    let selectedTab: string | undefined;

    const body = new BoxRenderable(renderer, {
        id: "body",
        width: "100%",
        flexGrow: 1,
        flexDirection: "row",
        onMouseDrag: (event: MouseEvent) => {
            if (!dragging) return;
            event.preventDefault();
            event.stopPropagation();
            resize(renderer.terminalWidth - event.x - 1);
        },
        onMouseUp: (event: MouseEvent) => {
            if (!dragging) return;
            dragging = false;
            divider.borderColor = theme.handle;
            event.stopPropagation();
            options.onWidthChanged?.(width);
        },
    });

    const divider = new BoxRenderable(renderer, {
        id: "sidebar-divider",
        width: DIVIDER_WIDTH,
        height: "100%",
        flexShrink: 0,
        visible: false,
        border: ["left"],
        borderColor: theme.handle,
        onMouseDown: (event: MouseEvent) => {
            event.preventDefault();
            event.stopPropagation();
            dragging = true;
            divider.borderColor = theme.handleActive;
        },
    });
    const content = new ScrollBoxRenderable(renderer, {
        id: "sidebar-content",
        flexGrow: 1,
        width: "100%",
        stickyScroll: true,
        stickyStart: "bottom",
        scrollY: true,
        // Reserve a column inside the scrollbar. Content padding does not shrink OpenTUI's full-width rows, so it would still paint flush.
        wrapperOptions: { paddingRight: 1 },
        contentOptions: {
            flexDirection: "column",
            gap: 0,
        },
    });
    let selectionBlocks: readonly TuiSidebarBlock[] | undefined;
    let panelDragged = false;
    const sidebarColumn = new BoxRenderable(renderer, {
        id: "sidebar-column",
        width,
        height: "100%",
        flexShrink: 0,
        flexDirection: "column",
        visible: false,
        onMouseDrag: () => {
            panelDragged = true;
        },
        onMouseDragEnd: () => {
            panelDragged = true;
        },
        onMouseUp: (event: MouseEvent) => {
            const dragged = panelDragged;
            panelDragged = false;
            event.stopPropagation();
            options.onPanelRelease?.();
            if (!dragged) {
                options.onPanelClick?.();
            }
        },
    });
    const panel = new BoxRenderable(renderer, {
        id: "sidebar",
        width: "100%",
        flexGrow: 1,
        flexDirection: "column",
        paddingLeft: 1,
        paddingTop: 0,
        paddingBottom: 1,
    });
    const header = new TextRenderable(renderer, {
        id: "sidebar-header",
        content: "",
        fg: theme.muted,
        attributes: TextAttributes.BOLD,
        width: "100%",
        height: 1,
        marginBottom: PANE_HEADER_GAP,
        onMouseUp: (event: MouseEvent) => {
            if (renderer.getSelection()?.getSelectedText()) return;
            event.preventDefault();
            event.stopPropagation();
            options.onHeaderClick?.();
        },
        visible: false,
    });
    const sidebarFocusRail = new TextRenderable(renderer, {
        id: "sidebar-focus-rail",
        width: "100%",
        height: 1,
        flexShrink: 0,
        visible: false,
        content: "",
        fg: theme.focus,
    });
    const tabStrip = createTuiRightPaneTabs({
        renderer,
        theme,
        onSelect: (id) => options.onSelectTab?.(id),
        onClose: (id) => options.onCloseTab?.(id),
        onAdd: () => options.onAddTab?.(),
        onBack: () => options.onBack?.(),
        onHide: () => options.onHide?.(),
    });
    sidebarColumn.add(sidebarFocusRail);
    sidebarColumn.add(tabStrip.box);
    sidebarColumn.add(header);
    panel.add(content);
    sidebarColumn.add(panel);
    const pickerHost = new BoxRenderable(renderer, {
        id: "sidebar-picker-host",
        flexBasis: 0,
        minHeight: 0,
        onSizeChange: () => { if (mountedPicker !== undefined) options.onLayoutChanged?.(); },
        width: "100%",
        flexGrow: 1,
        overflow: "hidden",
        visible: false,
    });
    sidebarColumn.add(pickerHost);
    let mountedPicker: Renderable | undefined;
    const composerImagesHost = new BoxRenderable(renderer, {
        id: "sidebar-composer-images",
        width: "100%",
        flexShrink: 0,
        paddingLeft: 1,
        paddingRight: 1,
        visible: false,
    });
    sidebarColumn.add(composerImagesHost);
    const composerHost = new BoxRenderable(renderer, {
        id: "sidebar-composer-host",
        width: "100%",
        height: 4,
        flexShrink: 0,
        border: ["top"],
        borderColor: theme.inactive,
        paddingLeft: 1,
        paddingRight: 1,
        visible: false,
        onMouseDown: () => options.onComposerFocus?.(),
    });
    sidebarColumn.add(composerHost);
    const composerStatus = new TextRenderable(renderer, {
        width: "100%", height: 1, flexShrink: 0, marginBottom: 1,
        fg: theme.muted, selectable: false, visible: false,
    });
    sidebarColumn.add(composerStatus);
    let mountedComposer: Renderable | undefined;

    const mainColumn = new BoxRenderable(renderer, {
        id: "main-column",
        flexGrow: 1,
        flexDirection: "column",
    });
    const mainHeader = new TextRenderable(renderer, {
        id: "main-header",
        content: "",
        fg: theme.muted,
        attributes: TextAttributes.BOLD,
        width: "100%",
        height: 1,
        marginBottom: PANE_HEADER_GAP,
        onMouseUp: (event: MouseEvent) => {
            if (renderer.getSelection()?.getSelectedText()) return;
            event.preventDefault();
            event.stopPropagation();
            options.onMainHeaderClick?.();
        },
        visible: false,
    });
    const mainFocusRail = new TextRenderable(renderer, {
        id: "main-focus-rail",
        width: "100%",
        height: 1,
        flexShrink: 0,
        visible: false,
        content: "",
        fg: theme.focus,
    });
    mainColumn.add(mainFocusRail);
    mainColumn.add(mainHeader);
    mainColumn.add(options.transcript);
    if (options.homeSurface) mainColumn.add(options.homeSurface);
    if (options.mainNotice !== undefined) mainColumn.add(options.mainNotice);
    body.add(mainColumn);
    body.add(divider);
    body.add(sidebarColumn);

    function paintTabs(): void {
        const paneWidth = effectiveLayout() === "sidebar" ? renderer.terminalWidth : width;
        tabStrip.update(tabs, selectedTab, paneWidth);
        tabStrip.box.visible = tabs.length > 0 || mountedPicker !== undefined;
    }

    function resize(requested: number): void {
        const next = clampSidebarWidth(requested, renderer.terminalWidth);
        if (next === width) return;
        width = next;
        sidebarColumn.width = width;
        paintFocusRails();
        paintTabs();
        options.onLayoutChanged?.();
    }

    function effectiveLayout(): "main" | "split" | "sidebar" {
        if (!open) return "main";
        if (layout === "split" && renderer.terminalWidth < MIN_SPLIT_WIDTH) {
            return "main";
        }
        return layout;
    }

    function shown(): boolean {
        return effectiveLayout() !== "main";
    }

    function paintFocusRails(): void {
        const current = effectiveLayout();
        if (current !== "split") {
            setTextContent(mainFocusRail, "");
            setTextContent(sidebarFocusRail, "");
            mainFocusRail.visible = false;
            sidebarFocusRail.visible = false;
            return;
        }
        mainFocusRail.visible = true;
        sidebarFocusRail.visible = true;
        const mainWidth = Math.max(
            0,
            renderer.terminalWidth - width - DIVIDER_WIDTH,
        );
        const rightFocused = focused || documentFocused;
        setTextContent(mainFocusRail, (rightFocused ? "─" : "━").repeat(mainWidth));
        setTextContent(sidebarFocusRail, (rightFocused ? "━" : "─").repeat(width));
        mainFocusRail.fg = rightFocused
            ? theme.inactive
            : theme.focus;
        sidebarFocusRail.fg = rightFocused
            ? theme.focus
            : theme.inactive;
    }

    function apply(): void {
        const current = effectiveLayout();
        if (current === "main") {
            focused = false;
            documentFocused = false;
        }
        if (current !== "split") {
            dragging = false;
            divider.borderColor = theme.handle;
        }
        mainColumn.visible = current !== "sidebar";
        sidebarColumn.visible = current !== "main";
        sidebarColumn.width = current === "sidebar" ? "100%" : width;
        panel.paddingLeft = current === "sidebar" ? 2 : 1;
        divider.visible = current === "split";
        paintFocusRails();
        paintTabs();
        options.onLayoutChanged?.();
    }

    function createBlock(
        number: number,
        label: string,
        text: string,
        speaker?: string,
    ): {
        readonly block: TuiSidebarBlock;
        readonly paint: { label: TextRenderable; text: MarkdownRenderable };
    } {
        const node = new BoxRenderable(renderer, {
            id: `sidebar-block-${number}`,
            width: "100%",
            flexDirection: "column",
            marginTop: number > 1 ? 1 : 0,
        });
        const labelNode = new TextRenderable(renderer, {
            id: `sidebar-block-${number}-label`,
            content: label,
            fg: theme.muted,
            attributes: TextAttributes.BOLD,
            width: "100%",
            wrapMode: "word",
        });
        const textNode = new MarkdownRenderable(renderer, {
            id: `sidebar-block-${number}-text`,
            content: text,
            syntaxStyle,
            fg: theme.text,
            width: "100%",
            marginTop: 1,
        });
        node.add(labelNode);
        node.add(textNode);
        return {
            block: { node, speaker: speaker ?? label },
            paint: { label: labelNode, text: textNode },
        };
    }

    function removeBlocks(): void {
        selectionBlocks = undefined;
        for (const child of [...content.getChildren()]) {
            content.remove(child);
        }
        appended.length = 0;
        painted.length = 0;
        blocks = 0;
    }

    return {
        body,
        content,
        headers: () => [mainHeader, header],
        isFollowing: () =>
            content.scrollTop >= content.scrollHeight - content.viewport.height,
        scrollToBottom: () => content.scrollTo(content.scrollHeight),
        bounds: () => ({
            x: content.x,
            y: content.y,
            width: content.width,
            height: content.height,
        }),
        isOpen: () => open,
        isShown: shown,
        layout: effectiveLayout,
        cycleLayout(): "main" | "split" | "sidebar" {
            layout = layout === "split"
                ? "sidebar"
                : layout === "sidebar" ? "main" : "split";
            focused = layout === "sidebar";
            apply();
            return effectiveLayout();
        },
        setFocused(nextFocused): void {
            focused = nextFocused;
            // Keep the row mounted. OpenTUI can retain stale flex geometry when a child is repeatedly hidden and restored, which made the rail appear on first focus but not on later focus.
            paintFocusRails();
            options.onLayoutChanged?.();
        },
        setDocumentFocused(nextFocused): void {
            documentFocused = nextFocused && shown();
            paintFocusRails();
            options.onLayoutChanged?.();
        },
        isFocused: () => focused,
        setComposerStatus(text): void {
            setTextContent(composerStatus, text ? ` ${text}` : "");
        },
        setComposer(composer): void {
            if (mountedComposer === composer) return;
            if (mountedComposer !== undefined) composerHost.remove(mountedComposer);
            mountedComposer = composer;
            if (composer !== undefined) composerHost.add(composer);
            composerStatus.visible = composerHost.visible = composer !== undefined && mountedPicker === undefined;
            composerImagesHost.visible = composerHost.visible;
            options.onLayoutChanged?.();
        },
        setComposerImages(images): void {
            composerImagesHost.add(images);
        },
        setPicker(picker): void {
            if (mountedPicker === picker) return;
            if (mountedPicker !== undefined) pickerHost.remove(mountedPicker);
            mountedPicker = picker;
            if (picker !== undefined) pickerHost.add(picker);
            pickerHost.visible = picker !== undefined;
            panel.visible = picker === undefined;
            composerStatus.visible = composerHost.visible = mountedComposer !== undefined && picker === undefined;
            composerImagesHost.visible = composerHost.visible;
            paintTabs();
            options.onLayoutChanged?.();
        },
        pickerBounds: () => ({
            x: pickerHost.x,
            y: pickerHost.y,
            width: pickerHost.width,
            height: pickerHost.height,
        }),
        setMainComposer(composer, above = []): void {
            for (const row of above) mainColumn.add(row);
            mainColumn.add(composer);
        },
        setTabs(nextTabs, selectedId): void {
            tabs = nextTabs;
            selectedTab = selectedId;
            paintTabs();
            options.onLayoutChanged?.();
        },
        setHeader(text): void {
            if (headerText === text) return;
            headerText = text;
            header.content = text ?? "";
            header.visible = text !== undefined && text.length > 0;
            options.onLayoutChanged?.();
        },
        setMainHeader(text): void {
            if (mainHeaderText === text) return;
            mainHeaderText = text;
            mainHeader.content = text ?? "";
            mainHeader.visible = text !== undefined && text.length > 0;
            options.onLayoutChanged?.();
        },
        open(): void {
            open = true;
            layout = "split";
            resize(width);
            apply();
        },
        close(): void {
            open = false;
            apply();
        },
        refit(): void {
            resize(width);
            apply();
        },
        append(label: string, text: string, speaker?: string): void {
            blocks += 1;
            const created = createBlock(blocks, label, text, speaker);
            painted.push(created.paint);
            appended.push(created.block);
            content.add(created.block.node);
            options.onLayoutChanged?.();
        },
        replace(nextBlocks): void {
            const retained = Math.min(appended.length, nextBlocks.length);
            for (let index = 0; index < retained; index += 1) {
                const next = nextBlocks[index]!;
                const paint = painted[index]!;
                paint.label.content = next.label;
                paint.text.content = next.text;
                appended[index] = {
                    node: appended[index]!.node,
                    speaker: next.speaker ?? next.label,
                };
            }
            while (appended.length > nextBlocks.length) {
                const removed = appended.pop()!;
                painted.pop();
                content.remove(removed.node);
            }
            blocks = appended.length;
            for (const next of nextBlocks.slice(retained)) {
                blocks += 1;
                const created = createBlock(
                    blocks,
                    next.label,
                    next.text,
                    next.speaker,
                );
                painted.push(created.paint);
                appended.push(created.block);
                content.add(created.block.node);
            }
            options.onLayoutChanged?.();
        },
        setTranscriptBlocks(nextBlocks): void {
            selectionBlocks = nextBlocks;
        },
        replaceRendered(nextBlocks): void {
            selectionBlocks = undefined;
            let retained = 0;
            while (
                retained < appended.length
                && retained < nextBlocks.length
                && appended[retained]!.node === nextBlocks[retained]!.node
            ) {
                appended[retained] = nextBlocks[retained]!;
                retained += 1;
            }
            while (appended.length > retained) {
                const removed = appended.pop()!;
                content.remove(removed.node);
            }
            painted.length = 0;
            for (const block of nextBlocks.slice(retained)) {
                appended.push(block);
                content.add(block.node);
            }
            blocks = appended.length;
            options.onLayoutChanged?.();
        },
        blocks: () => selectionBlocks ?? appended,
        clear(): void {
            removeBlocks();
            options.onLayoutChanged?.();
        },
        setTheme(next: TuiSidebarTheme, nextSyntaxStyle: SyntaxStyle): void {
            theme = next;
            syntaxStyle = nextSyntaxStyle;
            header.fg = theme.muted;
            mainHeader.fg = theme.muted;
            composerHost.borderColor = theme.inactive;
            composerStatus.fg = theme.muted;
            divider.borderColor = dragging
                ? theme.handleActive
                : theme.handle;
            paintFocusRails();
            tabStrip.setTheme(theme);
            for (const block of painted) {
                block.label.fg = theme.muted;
                block.text.fg = theme.text;
                block.text.syntaxStyle = syntaxStyle;
            }
        },
        width: () => width,
    };
}

export function clampSidebarWidth(
    requested: number,
    terminalWidth: number,
): number {
    const room = terminalWidth - MIN_TRANSCRIPT_WIDTH - DIVIDER_WIDTH;
    if (room < MIN_SIDEBAR_WIDTH) {
        return MIN_SIDEBAR_WIDTH;
    }
    return Math.min(Math.max(Math.round(requested), MIN_SIDEBAR_WIDTH), room);
}
