// Runs in the browser. The page server transpiles this file alone, so it imports nothing.

interface Block {
    readonly kind: string;
    readonly text: string;
    readonly html: string;
}

interface Comment {
    readonly id: string;
    readonly quote: string;
    readonly index: number;
    readonly body: string;
    readonly createdAt: string;
    readonly status: "open" | "closed";
    readonly closedAt?: string;
    readonly closedBy?: "agent" | "user";
    readonly sentAt?: string;
    readonly outdated: boolean;
    readonly blockIndex: number;
}

interface ArtifactState {
    readonly sessionId: string;
    readonly name: string;
    readonly title: string;
    readonly viewer: string;
    readonly exists: boolean;
    readonly updatedAt?: string;
    readonly blocks: readonly Block[];
    readonly comments: readonly Comment[];
    readonly version: string;
}

interface ArtifactSummary {
    readonly sessionId: string;
    readonly name: string;
    readonly title: string;
    readonly updatedAt: string;
    readonly openComments: number;
}

interface ArtifactListing {
    readonly artifacts: readonly ArtifactSummary[];
    readonly total: number;
    // The most the server lists in one answer.
    readonly limit: number;
}

interface SessionTabs {
    readonly artifacts: readonly { readonly name: string; readonly title: string }[];
    readonly total: number;
    readonly newest?: string;
}

interface Draft {
    readonly quote: string;
    readonly index: number;
    text: string;
    send: boolean;
}

interface Context {
    readonly api: string;
    readonly page: string;
    readonly desktop: {
        setContextProvider(provider: (() => Promise<{ readonly label: string; readonly text: string } | undefined>) | undefined): void;
        recordVisit(query: Readonly<Record<string, string>>, options?: { readonly replace?: boolean }): void;
    };
}

type CommentMode = "open" | "all" | "hidden";

const POLL_MS = 1000;
const PAGE_SIZE = 50;
const EMBED_MAX_HEIGHT = 1200;
// Appended to each embed: reports its height, and follows the page's light or dark theme.
const EMBED_SHIM = `<style>:root{color-scheme:light dark}</style><script>(()=>{const post=()=>parent.postMessage({artifactsEmbedHeight:document.documentElement.scrollHeight},"*");new ResizeObserver(post).observe(document.documentElement);addEventListener("load",post);})();</script>`;
const STYLE_ID = "artifacts-page-style";
const MODE_KEY = "artifacts-comment-mode";
const NO_ARTIFACTS = "No artifacts yet. An artifact appears here when an agent writes one with artifact_write.";
const CANNOT_LOAD = "Can't load artifacts right now.";
const LOADING = "Loading...";

const ICON_COMMENT = `<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path fill="currentColor" d="M3 2.5h10A1.5 1.5 0 0 1 14.5 4v6a1.5 1.5 0 0 1-1.5 1.5H7.2L4 14v-2.5H3A1.5 1.5 0 0 1 1.5 10V4A1.5 1.5 0 0 1 3 2.5Z"/></svg>`;
const ICON_CHEVRON = `<svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="1.6" d="m4 6 4 4 4-4"/></svg>`;
const ICON_SEND = `<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="1.6" d="M8 13V3M3.5 7.5 8 3l4.5 4.5"/></svg>`;

export function mount(root: HTMLElement, context: Context): () => void {
    installStyle();
    let view: ArtifactList | ArtifactView | undefined;
    const show = (): void => {
        view?.stop();
        root.replaceChildren();
        const params = new URLSearchParams(window.location.search);
        const session = params.get("session");
        const artifact = params.get("artifact");
        view = session === null
            ? new ArtifactList(root, context)
            : artifact === null
                ? new ArtifactSession(root, context, session, replace)
                : new ArtifactView(root, context, session, artifact, navigate);
        view.start();
        reportPlace(session, artifact);
    };
    // The desktop labels this tab by the artifact or session it shows, so every place change is reported.
    const reportPlace = (session: string | null, artifact: string | null): void => {
        const place: Record<string, string> = {};
        if (session !== null) place.session = session;
        if (session !== null && artifact !== null) place.artifact = artifact;
        context.desktop.recordVisit(place, { replace: true });
    };
    const navigate = (name: string): void => {
        const url = new URL(window.location.href);
        url.searchParams.set("artifact", name);
        window.history.pushState(null, "", url);
        show();
    };
    const replace = (name: string): void => {
        const url = new URL(window.location.href);
        url.searchParams.set("artifact", name);
        window.history.replaceState(null, "", url);
        show();
    };
    window.addEventListener("popstate", show);
    show();
    return () => {
        window.removeEventListener("popstate", show);
        view?.stop();
        root.replaceChildren();
    };
}

// A session with no artifact named in the URL opens its newest one, or says it has none.
class ArtifactSession {
    private timer: ReturnType<typeof setInterval> | undefined;
    private asking = false;
    private answered = false;
    private stopped = false;

    constructor(
        private readonly root: HTMLElement,
        private readonly context: Context,
        private readonly session: string,
        private readonly replace: (name: string) => void,
    ) {}

    start(): void {
        this.root.replaceChildren(message(LOADING));
        void this.resolve();
        this.timer = setInterval(() => {
            if (!document.hidden) void this.resolve();
        }, POLL_MS * 3);
    }

    stop(): void {
        this.stopped = true;
        clearInterval(this.timer);
    }

    // Asks until there is an artifact to open, one request at a time.
    private async resolve(): Promise<void> {
        if (this.asking) return;
        this.asking = true;
        try {
            const response = await fetch(`${this.context.api}session-tabs?session=${encodeURIComponent(this.session)}&newest=1`);
            if (!response.ok) throw new Error(String(response.status));
            const tabs = await response.json() as SessionTabs;
            if (this.stopped) return;
            if (typeof tabs.newest === "string" && tabs.newest.length > 0) {
                this.replace(tabs.newest);
                return;
            }
            this.answered = true;
            this.root.replaceChildren(message(NO_ARTIFACTS));
        } catch {
            if (!this.stopped && !this.answered) this.root.replaceChildren(message(CANNOT_LOAD));
        } finally {
            this.asking = false;
        }
    }
}

class ArtifactList {
    private timer: ReturnType<typeof setInterval> | undefined;
    private version = "";
    private shown = PAGE_SIZE;
    private stopped = false;

    constructor(private readonly root: HTMLElement, private readonly context: Context) {}

    start(): void {
        this.root.replaceChildren(message(LOADING));
        void this.refresh(true);
        this.timer = setInterval(() => void this.refresh(), POLL_MS * 3);
    }

    stop(): void {
        this.stopped = true;
        clearInterval(this.timer);
    }

    private async refresh(force = false): Promise<void> {
        if (document.hidden && !force) return;
        let body: ArtifactListing;
        try {
            const response = await fetch(`${this.context.api}artifacts?limit=${this.shown}`);
            if (!response.ok) throw new Error(String(response.status));
            body = await response.json() as ArtifactListing;
        } catch {
            // A list already on screen stays. The next poll asks again either way.
            if (!this.stopped && this.version === "") this.root.replaceChildren(message(CANNOT_LOAD));
            return;
        }
        if (this.stopped) return;
        const version = JSON.stringify(body);
        if (version === this.version) return;
        this.version = version;
        this.render(body);
    }

    private render({ artifacts, total, limit }: ArtifactListing): void {
        if (artifacts.length === 0) {
            this.root.replaceChildren(message(NO_ARTIFACTS));
            return;
        }
        this.root.replaceChildren();
        const wrap = el("div", "artifacts");
        // Sessions in the order of their newest artifact, each with its artifacts newest first.
        const groups = new Map<string, ArtifactSummary[]>();
        for (const artifact of artifacts) groups.set(artifact.sessionId, [...(groups.get(artifact.sessionId) ?? []), artifact]);
        for (const [sessionId, members] of groups) {
            const group = el("section", "artifacts-group");
            group.dataset.session = sessionId;
            group.append(el("h2", "artifacts-group-title", `Session ${sessionId.slice(0, 8)}`));
            const list = el("div", "artifacts-list");
            for (const artifact of members) {
                const row = el("a", "artifacts-row") as HTMLAnchorElement;
                row.href = artifactHref(this.context.page, artifact.sessionId, artifact.name);
                row.append(
                    el("span", "artifacts-row-title", artifact.title),
                    el("span", "artifacts-row-meta", [
                        artifact.name,
                        ago(artifact.updatedAt),
                        ...(artifact.openComments > 0 ? [`${artifact.openComments} open`] : []),
                    ].join(" · ")),
                );
                list.append(row);
            }
            group.append(list);
            wrap.append(group);
        }
        if (total > artifacts.length) {
            if (this.shown < limit) {
                const more = button(`Show more (${artifacts.length} of ${total})`, () => {
                    this.shown = Math.min(this.shown + PAGE_SIZE, limit);
                    void this.refresh(true);
                });
                more.classList.add("artifacts-more");
                wrap.append(more);
            } else {
                wrap.append(el("p", "artifacts-empty", `Showing the newest ${artifacts.length} of ${total}.`));
            }
        }
        this.root.append(wrap);
    }
}

class ArtifactView {
    private timer: ReturnType<typeof setInterval> | undefined;
    private state: ArtifactState | undefined;
    private tabs: SessionTabs | undefined;
    private tabsTimer: ReturnType<typeof setInterval> | undefined;
    private stopped = false;
    private readonly drafts = new Map<string, Draft>();
    private readonly expanded = new Set<string>();
    // Why a comment the user asked to send did not reach the session. Kept until reload.
    private readonly unsent = new Map<string, string>();
    private failed = false;
    private mode: CommentMode = readMode();
    private menuOpen = false;
    private shownBlocks: string | undefined;
    private renderedTabs: string | undefined;
    private revealedSelectedTab = false;
    private readonly closeMenu = (event: Event): void => {
        if (!this.menuOpen) return;
        if (event instanceof KeyboardEvent && event.key !== "Escape") return;
        if (event.target instanceof Node && this.root.querySelector(".artifacts-tools")?.contains(event.target)) return;
        this.menuOpen = false;
        this.render();
    };

    // Any embed can post this, so it only ever resizes the frame that sent it.
    private readonly onEmbedHeight = (event: MessageEvent): void => {
        const height = (event.data as { artifactsEmbedHeight?: unknown } | null)?.artifactsEmbedHeight;
        if (typeof height !== "number" || !Number.isFinite(height)) return;
        for (const frame of Array.from(this.root.querySelectorAll<HTMLIFrameElement>("iframe.pb-embed"))) {
            if (frame.contentWindow !== event.source) continue;
            frame.style.height = `${Math.min(Math.max(Math.ceil(height), 32), EMBED_MAX_HEIGHT)}px`;
        }
    };

    private readonly onVisible = (): void => {
        if (!document.hidden) void this.refresh();
    };

    constructor(
        private readonly root: HTMLElement,
        private readonly context: Context,
        private readonly session: string,
        private readonly artifact: string,
        private readonly navigate: (name: string) => void,
    ) {}

    start(): void {
        void this.refresh(true);
        void this.refreshTabs();
        this.timer = setInterval(() => void this.refresh(), POLL_MS);
        this.tabsTimer = setInterval(() => void this.refreshTabs(), POLL_MS * 3);
        document.addEventListener("mousedown", this.closeMenu);
        document.addEventListener("keydown", this.closeMenu);
        document.addEventListener("visibilitychange", this.onVisible);
        window.addEventListener("message", this.onEmbedHeight);
    }

    stop(): void {
        this.stopped = true;
        clearInterval(this.timer);
        clearInterval(this.tabsTimer);
        document.removeEventListener("mousedown", this.closeMenu);
        document.removeEventListener("keydown", this.closeMenu);
        document.removeEventListener("visibilitychange", this.onVisible);
        window.removeEventListener("message", this.onEmbedHeight);
        this.context.desktop.setContextProvider(undefined);
    }

    private async refreshTabs(): Promise<void> {
        if (document.hidden) return;
        try {
            const response = await fetch(`${this.context.api}session-tabs?session=${encodeURIComponent(this.session)}&artifact=${encodeURIComponent(this.artifact)}`);
            if (!response.ok) return;
            const tabs = await response.json() as SessionTabs;
            if (this.stopped || JSON.stringify(tabs) === JSON.stringify(this.tabs)) return;
            this.tabs = tabs;
            this.render();
        } catch {
            // Keep the last tab list while the page server is unavailable.
        }
    }

    private async refresh(force = false): Promise<void> {
        if (document.hidden && !force) return;
        try {
            const query = `session=${encodeURIComponent(this.session)}&artifact=${encodeURIComponent(this.artifact)}`;
            const response = await fetch(`${this.context.api}artifact?${query}`);
            if (!response.ok) throw new Error(String(response.status));
            const next = await response.json() as ArtifactState;
            if (this.stopped) return;
            const recovered = this.failed;
            this.failed = false;
            if (!force && !recovered && next.version === this.state?.version) return;
            this.state = next;
            this.context.desktop.setContextProvider(next.exists ? () => this.snapshot() : undefined);
        } catch {
            if (this.stopped || this.failed) return;
            this.failed = true;
        }
        this.render();
    }

    private async snapshot(): Promise<{ readonly label: string; readonly text: string }> {
        const query = `session=${encodeURIComponent(this.session)}&artifact=${encodeURIComponent(this.artifact)}`;
        const response = await fetch(`${this.context.api}snapshot?${query}`);
        if (!response.ok) {
            throw new Error(response.status === 413
                ? "Artifact is too large to add to context."
                : `Cannot add artifact to context (HTTP ${response.status}).`);
        }
        const snapshot = await response.json() as { readonly sessionId: string; readonly name: string; readonly markdown: string };
        const title = this.state?.title ?? this.artifact;
        return {
            label: title,
            text: `Session: ${snapshot.sessionId}\nArtifact: ${snapshot.name}\nTitle: ${title}\n\n${snapshot.markdown}`,
        };
    }

    private async post(path: string, body: Record<string, unknown>): Promise<Record<string, unknown>> {
        const response = await fetch(`${this.context.api}${path}`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ session: this.session, artifact: this.artifact, ...body }),
        });
        const reply = await response.json().catch(() => ({})) as Record<string, unknown>;
        await this.refresh(true);
        return reply;
    }

    private setMode(mode: CommentMode): void {
        this.mode = mode;
        this.menuOpen = false;
        writeMode(mode);
        this.render();
    }

    private render(): void {
        if (this.stopped) return;
        const focus = captureFocus();
        const state = this.state;
        const wrapClass = `artifacts artifacts-artifact${this.mode === "hidden" ? " artifacts-no-margin" : ""}`;
        const shown = state?.exists === true ? blocksKey(state.blocks) : undefined;
        let current = this.root.querySelector<HTMLElement>(":scope > .artifacts-artifact");
        if (current === null) {
            current = el("div", wrapClass);
            current.append(this.header(state));
            this.root.replaceChildren(current);
        } else {
            current.className = wrapClass;
            current.querySelector(":scope > .artifacts-head")?.replaceWith(this.header(state));
        }
        this.updateTabStrip(current);
        const body = current.querySelector<HTMLElement>(":scope > .artifacts-body");
        if (state !== undefined && shown !== undefined && shown === this.shownBlocks && body) {
            this.patchDocument(body, state);
        } else {
            this.shownBlocks = shown;
            const content = state === undefined
                ? el("p", "artifacts-empty", this.failed ? "Can't load this artifact right now." : "Loading...")
                : !state.exists
                    ? el("p", "artifacts-empty", `No artifact named ${this.artifact} yet. It appears here as soon as the agent writes it.`)
                    : this.document(state);
            const previous = current.children[2];
            if (previous) previous.replaceWith(content);
            else current.append(content);
        }
        restoreFocus(this.root, focus);
    }

    private updateTabStrip(current: HTMLElement): void {
        const previous = current.querySelector<HTMLElement>(":scope > .artifacts-tabs-wrap");
        const version = JSON.stringify(this.tabs);
        if (previous && version === this.renderedTabs) return;
        const oldStrip = previous?.querySelector<HTMLElement>(".artifacts-tabs");
        const active = document.activeElement;
        const focusedName = active instanceof HTMLElement && oldStrip?.contains(active) ? active.dataset.artifact : undefined;
        const strip = this.tabStrip();
        if (previous) previous.replaceWith(strip);
        else current.querySelector(":scope > .artifacts-head")?.after(strip);
        this.renderedTabs = version;
        const newStrip = strip.querySelector<HTMLElement>(".artifacts-tabs");
        if (newStrip && oldStrip) newStrip.scrollLeft = oldStrip.scrollLeft;
        if (focusedName !== undefined && newStrip) {
            const tabs = Array.from(newStrip.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
            const focused = tabs.find((tab) => tab.dataset.artifact === focusedName);
            if (focused) {
                tabs.forEach((tab) => { tab.tabIndex = tab === focused ? 0 : -1; });
                focused.focus({ preventScroll: true });
            }
        }
        if (!this.revealedSelectedTab && newStrip) {
            const selected = newStrip.querySelector<HTMLElement>('[aria-selected="true"]');
            if (selected) {
                const bounds = newStrip.getBoundingClientRect();
                const tabBounds = selected.getBoundingClientRect();
                const left = bounds.left + newStrip.clientLeft;
                const right = left + newStrip.clientWidth;
                const clippedLeft = tabBounds.left < left;
                const clippedRight = tabBounds.right > right;
                if (clippedLeft !== clippedRight) {
                    const alignLeft = tabBounds.width <= newStrip.clientWidth ? clippedLeft : clippedRight;
                    newStrip.scrollLeft += alignLeft ? tabBounds.left - left : tabBounds.right - right;
                }
                this.revealedSelectedTab = true;
            }
        }
    }

    private tabStrip(): HTMLElement {
        const wrap = el("div", "artifacts-tabs-wrap");
        if (this.tabs === undefined || this.tabs.total < 2) return wrap;
        const strip = el("div", "artifacts-tabs");
        strip.setAttribute("role", "tablist");
        strip.setAttribute("aria-label", "Session artifacts");
        for (const tab of this.tabs.artifacts) {
            const node = el("button", "artifacts-tab", tab.title) as HTMLButtonElement;
            node.type = "button";
            node.title = tab.title;
            node.dataset.artifact = tab.name;
            node.setAttribute("role", "tab");
            node.setAttribute("aria-selected", String(tab.name === this.artifact));
            node.tabIndex = tab.name === this.artifact ? 0 : -1;
            node.onclick = () => { if (tab.name !== this.artifact) this.navigate(tab.name); };
            node.onkeydown = (event) => {
                if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
                event.preventDefault();
                const buttons = Array.from(strip.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
                const next = (buttons.indexOf(node) + (event.key === "ArrowRight" ? 1 : -1) + buttons.length) % buttons.length;
                buttons.forEach((button, index) => { button.tabIndex = index === next ? 0 : -1; });
                buttons[next]?.focus();
            };
            strip.append(node);
        }
        wrap.append(strip);
        if (this.tabs.total > this.tabs.artifacts.length) {
            wrap.append(el("span", "artifacts-tabs-more", `${this.tabs.total - this.tabs.artifacts.length} more in the list`));
        }
        return wrap;
    }

    private header(state: ArtifactState | undefined): HTMLElement {
        const header = el("div", "artifacts-head");
        const crumbs = el("div", "artifacts-crumbs");
        const back = el("a", "artifacts-back", "Artifacts") as HTMLAnchorElement;
        back.href = this.context.page;
        crumbs.append(back, el("span", "artifacts-sep", "›"), el("span", "artifacts-name", state?.title ?? this.artifact));

        const open = state?.comments.filter((comment) => comment.status === "open").length ?? 0;
        const meta = el("div", "artifacts-meta");
        meta.append(
            el("span", this.failed ? "artifacts-live artifacts-live-off" : "artifacts-live", this.failed ? "offline" : "live"),
            el("span", "", [
                this.session.slice(0, 8),
                ...(state?.updatedAt === undefined ? [] : [`updated ${ago(state.updatedAt)}`]),
            ].join(" · ")),
        );

        header.append(crumbs, meta, this.tools(state?.viewer ?? "You", open));
        return header;
    }

    // Avatar plus a split button: the bubble toggles comments, the chevron picks which.
    private tools(viewer: string, open: number): HTMLElement {
        const tools = el("div", "artifacts-tools");
        tools.append(avatar(viewer));
        const split = el("div", "artifacts-split");
        const toggle = el("button", `artifacts-toggle${this.mode === "hidden" ? "" : " artifacts-on"}`) as HTMLButtonElement;
        toggle.type = "button";
        toggle.title = this.mode === "hidden" ? "Show comments" : "Hide comments";
        toggle.setAttribute("aria-pressed", String(this.mode !== "hidden"));
        toggle.innerHTML = ICON_COMMENT;
        if (open > 0) toggle.append(el("span", "artifacts-count", String(open)));
        toggle.onclick = () => this.setMode(this.mode === "hidden" ? "open" : "hidden");
        const chevron = el("button", "artifacts-chevron") as HTMLButtonElement;
        chevron.type = "button";
        chevron.title = "Comment view";
        chevron.setAttribute("aria-haspopup", "menu");
        chevron.setAttribute("aria-expanded", String(this.menuOpen));
        chevron.innerHTML = ICON_CHEVRON;
        chevron.onclick = () => {
            this.menuOpen = !this.menuOpen;
            this.render();
        };
        split.append(toggle, chevron);
        tools.append(split);
        if (this.menuOpen) {
            const menu = el("div", "artifacts-menu");
            menu.setAttribute("role", "menu");
            const options: readonly (readonly [CommentMode, string])[] = [
                ["open", "Open comments"],
                ["all", "All comments"],
                ["hidden", "Hide comments"],
            ];
            for (const [mode, label] of options) {
                const item = el("button", `artifacts-menu-item${mode === this.mode ? " artifacts-menu-on" : ""}`, label) as HTMLButtonElement;
                item.type = "button";
                item.setAttribute("role", "menuitemradio");
                item.setAttribute("aria-checked", String(mode === this.mode));
                item.onclick = () => this.setMode(mode);
                menu.append(item);
            }
            tools.append(menu);
        }
        return tools;
    }

    private document(state: ArtifactState): HTMLElement {
        const artifact = el("div", "artifacts-body");
        this.eachBlock(state, (block, index, comments, drafts) => {
            artifact.append(this.block(state, block, index, comments, drafts));
        });
        return artifact;
    }

    // Rows stay in the page so embeds keep playing; only classes and margins are replaced.
    private patchDocument(artifact: HTMLElement, state: ArtifactState): void {
        const rows = Array.from(artifact.children) as HTMLElement[];
        this.eachBlock(state, (block, index, comments, drafts) => {
            const row = rows[index];
            if (row === undefined) return;
            row.className = blockClass(block, comments, drafts);
            row.querySelector(":scope > .pb-margin")?.replaceWith(this.margin(state, block, index, comments, drafts));
        });
    }

    private eachBlock(
        state: ArtifactState,
        visit: (block: Block, index: number, comments: readonly Comment[], drafts: readonly (readonly [string, Draft])[]) => void,
    ): void {
        const last = Math.max(0, state.blocks.length - 1);
        state.blocks.forEach((block, index) => {
            const comments = state.comments.filter((comment) =>
                comment.blockIndex === index && (this.mode === "all" || comment.status === "open")
            );
            const drafts = [...this.drafts.entries()].filter(([, draft]) =>
                placeDraft(draft, state.blocks, last) === index
            );
            visit(block, index, comments, drafts);
        });
    }

    private block(
        state: ArtifactState,
        block: Block,
        index: number,
        comments: readonly Comment[],
        drafts: readonly (readonly [string, Draft])[],
    ): HTMLElement {
        const row = el("div", blockClass(block, comments, drafts));
        row.append(blockBody(block), this.margin(state, block, index, comments, drafts));
        return row;
    }

    private margin(
        state: ArtifactState,
        block: Block,
        index: number,
        comments: readonly Comment[],
        drafts: readonly (readonly [string, Draft])[],
    ): HTMLElement {
        const margin = el("div", "pb-margin");
        if (this.mode === "hidden") return margin;
        for (const comment of comments) margin.append(this.comment(state, comment));
        for (const [key, draft] of drafts) margin.append(this.composer(state, key, draft));
        if (drafts.length === 0) {
            const add = el("button", "pb-add") as HTMLButtonElement;
            add.type = "button";
            add.title = "Comment on this block";
            add.setAttribute("aria-label", "Comment on this block");
            add.innerHTML = ICON_COMMENT;
            add.onclick = () => this.startDraft(block, index);
            margin.append(add);
        }
        return margin;
    }

    private startDraft(block: Block, index: number): void {
        const key = `${index}:${block.text}`;
        if (!this.drafts.has(key)) this.drafts.set(key, { quote: block.text, index, text: "", send: false });
        this.render();
        this.root.querySelector<HTMLTextAreaElement>(`textarea[data-draft="${CSS.escape(key)}"]`)?.focus();
    }

    private comment(state: ArtifactState, comment: Comment): HTMLElement {
        if (comment.status === "closed" && !this.expanded.has(comment.id)) {
            const folded = el("button", "pt pt-folded") as HTMLButtonElement;
            folded.type = "button";
            folded.append(
                el("span", "pt-folded-label", comment.closedBy === "agent" ? "Closed by agent" : "Closed"),
                el("span", "pt-folded-text", firstLine(comment.body)),
            );
            folded.onclick = () => {
                this.expanded.add(comment.id);
                this.render();
            };
            return folded;
        }
        const thread = el("div", `pt-thread${comment.status === "closed" ? " pt-closed" : ""}`);
        const card = el("div", "pt");
        const head = el("div", "pt-head");
        head.append(el("span", "pt-who", state.viewer), el("span", "pt-when", ago(comment.createdAt)));
        if (comment.outdated) head.append(el("span", "pt-badge", "Outdated"));
        if (comment.sentAt !== undefined) head.append(el("span", "pt-badge", "Sent to Vera"));
        if (comment.status === "closed") {
            head.append(el("span", "pt-badge", comment.closedBy === "agent" ? "Closed by agent" : "Closed"));
        }
        card.append(head);
        const quote = quoteLine(comment.quote);
        if (quote.length > 0) card.append(el("div", `pt-quote${comment.outdated ? " pt-quote-gone" : ""}`, quote));
        card.append(el("div", "pt-body", comment.body));
        const unsent = this.unsent.get(comment.id);
        if (unsent !== undefined && comment.sentAt === undefined) card.append(el("div", "pt-note", unsent));
        const actions = el("span", "pt-actions");
        if (comment.status === "closed") {
            actions.append(
                button("Collapse", () => {
                    this.expanded.delete(comment.id);
                    this.render();
                }),
                button("Reopen", () => void this.post("comment", { id: comment.id, action: "reopen" })),
            );
        } else {
            actions.append(button("Resolve", () => void this.post("comment", { id: comment.id, action: "close" })));
        }
        actions.append(button("Delete", () => void this.post("comment", { id: comment.id, action: "delete" })));
        head.append(actions);
        thread.append(avatar(state.viewer), card);
        return thread;
    }

    private composer(state: ArtifactState, key: string, draft: Draft): HTMLElement {
        const thread = el("div", "pt-thread pt-thread-active");
        const form = el("form", "pt pt-compose") as HTMLFormElement;
        const context = el("div", "pt-context");
        const quote = quoteLine(draft.quote);
        context.append(el("span", "pt-context-artifact", state.title));
        if (quote.length > 0) {
            context.append(el("span", "artifacts-sep", "›"), el("span", "pt-context-quote", quote));
            context.title = draft.quote;
        }
        const area = el("textarea", "pt-input") as HTMLTextAreaElement;
        area.dataset.draft = key;
        area.rows = 2;
        area.placeholder = "Add a comment";
        area.value = draft.text;
        const cancel = (): void => {
            this.drafts.delete(key);
            this.render();
        };
        const submit = async (): Promise<void> => {
            const text = draft.text.trim();
            if (text.length === 0) return;
            this.drafts.delete(key);
            const reply = await this.post("comments", { quote: draft.quote, index: draft.index, text, send: draft.send });
            const comment = reply.comment as { readonly id?: unknown } | undefined;
            if (draft.send && typeof comment?.id === "string" && reply.sent !== "queued") {
                this.unsent.set(comment.id, reply.sent === "not_found"
                    ? "Not sent to Vera: the session is not open."
                    : "Not sent to Vera: the host did not answer.");
                this.render();
            }
        };
        const send = el("button", "pt-send") as HTMLButtonElement;
        send.type = "submit";
        send.title = "Comment (⌘↵)";
        send.setAttribute("aria-label", "Comment");
        send.innerHTML = ICON_SEND;
        send.disabled = draft.text.trim().length === 0;
        area.oninput = () => {
            draft.text = area.value;
            send.disabled = draft.text.trim().length === 0;
        };
        area.onkeydown = (event) => {
            if (event.key === "Escape") cancel();
            if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
                event.preventDefault();
                void submit();
            }
        };
        form.onsubmit = (event) => {
            event.preventDefault();
            void submit();
        };
        const sendTo = el("label", "pt-sendto");
        const box = el("input", "") as HTMLInputElement;
        box.type = "checkbox";
        box.checked = draft.send;
        box.onchange = () => {
            draft.send = box.checked;
        };
        sendTo.append(box, document.createTextNode("Send to Vera"));
        sendTo.title = "Also send this comment to the session. Its inbox rules decide whether it starts a turn.";
        const foot = el("div", "pt-foot");
        foot.append(sendTo, el("span", "pt-hint", "Esc to cancel"), send);
        form.append(context, area, foot);
        thread.append(avatar(state.viewer), form);
        return thread;
    }
}

function artifactHref(page: string, sessionId: string, name: string): string {
    return `${page}?session=${encodeURIComponent(sessionId)}&artifact=${encodeURIComponent(name)}`;
}

function placeDraft(draft: Draft, blocks: readonly Block[], last: number): number {
    let best: number | undefined;
    blocks.forEach((block, index) => {
        if (block.text !== draft.quote) return;
        if (best === undefined || Math.abs(index - draft.index) < Math.abs(best - draft.index)) best = index;
    });
    return best ?? Math.min(draft.index, last);
}

function readMode(): CommentMode {
    try {
        const stored = localStorage.getItem(MODE_KEY);
        return stored === "all" || stored === "hidden" ? stored : "open";
    } catch {
        return "open";
    }
}

function writeMode(mode: CommentMode): void {
    try {
        localStorage.setItem(MODE_KEY, mode);
    } catch {
        // Private windows can refuse storage; the mode just resets on reload.
    }
}

interface FocusSnapshot {
    readonly key: string;
    readonly start: number;
    readonly end: number;
}

function captureFocus(): FocusSnapshot | undefined {
    const active = document.activeElement;
    if (!(active instanceof HTMLTextAreaElement) || active.dataset.draft === undefined) return undefined;
    return { key: active.dataset.draft, start: active.selectionStart, end: active.selectionEnd };
}

function restoreFocus(root: HTMLElement, focus: FocusSnapshot | undefined): void {
    if (focus === undefined) return;
    const area = root.querySelector<HTMLTextAreaElement>(`textarea[data-draft="${CSS.escape(focus.key)}"]`);
    if (area === null) return;
    area.focus();
    area.setSelectionRange(focus.start, focus.end);
}

function avatar(name: string): HTMLElement {
    const node = el("span", "artifacts-avatar", (name.trim()[0] ?? "?").toUpperCase());
    node.title = name;
    return node;
}

function blockClass(
    block: Block,
    comments: readonly Comment[],
    drafts: readonly (readonly [string, Draft])[],
): string {
    const classes = ["pb", `pb-${block.kind}`];
    if (embedSource(block) !== undefined) classes.push("pb-wide");
    if (comments.some((comment) => comment.status === "open")) classes.push("pb-has-open");
    if (drafts.length > 0) classes.push("pb-active");
    return classes.join(" ");
}

function blockBody(block: Block): HTMLElement {
    const body = el("div", "pb-body");
    const source = embedSource(block);
    if (source === undefined) {
        body.innerHTML = block.html;
        return body;
    }
    const frame = document.createElement("iframe");
    frame.className = "pb-embed";
    // Scripts run on an opaque origin: the embed cannot call this page's API or read its storage.
    frame.setAttribute("sandbox", "allow-scripts");
    frame.setAttribute("referrerpolicy", "no-referrer");
    frame.title = "Embedded content";
    frame.srcdoc = `${source}\n${EMBED_SHIM}`;
    body.append(frame);
    return body;
}

// A fenced block whose info string is `html embed` runs as a sandboxed page.
export function embedSource(block: Block): string | undefined {
    if (block.kind !== "code") return undefined;
    const lines = block.text.split("\n");
    const open = /^(`{3,}|~{3,})[ \t]*html[ \t]+embed[ \t]*$/.exec(lines[0] ?? "");
    if (open === null) return undefined;
    const fence = open[1] ?? "";
    const closed = lines.length > 1 && (lines[lines.length - 1] ?? "").trim().startsWith(fence);
    return lines.slice(1, closed ? -1 : undefined).join("\n");
}

function blocksKey(blocks: readonly Block[]): string {
    return JSON.stringify(blocks.map((block) => block.text));
}

// The page when all it has to show is one line.
function message(text: string): HTMLElement {
    const wrap = el("div", "artifacts");
    wrap.append(el("p", "artifacts-empty", text));
    return wrap;
}

function el(tag: string, className: string, text?: string): HTMLElement {
    const node = document.createElement(tag);
    if (className.length > 0) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
}

function button(label: string, onClick: () => void): HTMLButtonElement {
    const node = el("button", "pt-action", label) as HTMLButtonElement;
    node.type = "button";
    node.onclick = onClick;
    return node;
}

function firstLine(text: string): string {
    const line = text.trim().split("\n")[0] ?? "";
    return line.length > 120 ? `${line.slice(0, 120)}...` : line;
}

export function quoteLine(markdown: string): string {
    // An embed has no text worth quoting.
    if (embedSource({ kind: "code", text: markdown.trim(), html: "" }) !== undefined) return "";
    const lines = markdown.trim().split("\n");
    const code = /^(`{3,}|~{3,})/.test(lines[0] ?? "") ? lines.slice(1).join("\n") : markdown;
    return firstLine(code).replace(/^(#{1,6}|[-*+]|\d+[.)])\s+/, "");
}

function ago(iso: string): string {
    const seconds = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 1000));
    if (seconds < 10) return "just now";
    if (seconds < 60) return `${seconds}s ago`;
    if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`;
    if (seconds < 86_400) return `${Math.floor(seconds / 3600)}h ago`;
    return new Date(iso).toLocaleDateString();
}

function installStyle(): void {
    if (document.getElementById(STYLE_ID) !== null) return;
    const style = document.createElement("style");
    style.id = STYLE_ID;
    style.textContent = PAGE_CSS;
    document.head.append(style);
}

// The 80-character table row limit in the artifact_write description (extension.ts) fits this 720px column; change both together.
const PAGE_CSS = `
.artifacts { max-width: 760px; margin: 0 auto; padding: 4px 0 64px; }
.artifacts-artifact { max-width: 1100px; }
.artifacts-empty { color: var(--faint); font-size: 13px; margin: 40px 0; text-align: center; }
.artifacts-head { position: sticky; top: 0; z-index: 2; display: flex; align-items: center; gap: 16px; margin-bottom: 20px; padding: 8px 0 12px; border-bottom: 1px solid var(--line); background: var(--bg); }
.artifacts-crumbs { display: flex; align-items: center; gap: 8px; min-width: 0; font-size: 13px; }
.artifacts-back { color: var(--muted); text-decoration: none; }
.artifacts-back:hover { color: var(--fg); }
.artifacts-sep { color: var(--faint); }
.artifacts-name { color: var(--fg); font-weight: 500; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.artifacts-meta { margin-left: auto; display: flex; align-items: center; gap: 10px; color: var(--faint); font-size: 12px; font-variant-numeric: tabular-nums; white-space: nowrap; }
.artifacts-live { display: inline-flex; align-items: center; gap: 6px; color: var(--muted); }
.artifacts-live::before { content: ""; width: 6px; height: 6px; border-radius: 50%; background: var(--est); }
.artifacts-live-off::before { background: var(--faint); }
.artifacts-tools { position: relative; display: flex; align-items: center; gap: 8px; }
.artifacts-avatar { flex: none; display: inline-flex; align-items: center; justify-content: center; width: 26px; height: 26px; border-radius: 50%; background: var(--fill-2); color: var(--fg); font-size: 12px; font-weight: 600; box-shadow: 0 0 0 1px var(--line-2); }
.artifacts-split { display: inline-flex; overflow: hidden; border: thin solid var(--vera-border-input); border-radius: var(--vera-radius); background: var(--vera-surface-input); }
.artifacts-split button { display: inline-flex; align-items: center; gap: 5px; height: 26px; padding: 0 8px; color: var(--muted); }
.artifacts-split button:hover, .artifacts-split button:focus-visible { color: var(--fg); background: var(--fill); outline: none; }
.artifacts-toggle.artifacts-on { color: var(--est); background: color-mix(in srgb, var(--est) 14%, transparent); }
.artifacts-toggle.artifacts-on:hover { color: var(--est); background: color-mix(in srgb, var(--est) 20%, transparent); }
.artifacts-chevron { border-left: 1px solid var(--line-2) !important; padding: 0 6px !important; }
.artifacts-count { font-size: 11px; font-variant-numeric: tabular-nums; }
.artifacts-menu { position: absolute; right: 0; top: 32px; min-width: 170px; padding: calc(var(--vera-space) * 1.5); background: var(--vera-surface-menu); border: thin solid var(--vera-border); border-radius: calc(var(--vera-radius) * 1.5); box-shadow: var(--vera-shadow); display: flex; flex-direction: column; }
.artifacts-menu-item { text-align: left; padding: 6px 10px; color: var(--muted); font-size: 13px; border-radius: var(--vera-radius); }
.artifacts-menu-item:hover, .artifacts-menu-item:focus-visible { color: var(--fg); background: var(--vera-surface-selected); outline: none; }
.artifacts-menu-on { color: var(--fg); }
.artifacts-menu-on::after { content: "✓"; float: right; color: var(--est); }
.artifacts-group { margin: 0 0 24px; }
.artifacts-group-title { margin: 0 0 8px; color: var(--muted); font-size: 12px; font-weight: 500; letter-spacing: 0.02em; }
.artifacts-more { margin: 0 auto; display: block; padding: 6px 10px; border: thin solid var(--vera-border-input); border-radius: var(--vera-radius); background: var(--vera-surface-input); }
.artifacts-more:hover { background: var(--vera-surface-selected); }
.artifacts-list { overflow: hidden; border: 1px solid var(--line); border-radius: var(--vera-radius-lg); background: var(--card); }
.artifacts-row { display: flex; justify-content: space-between; gap: 16px; padding: 12px 14px; color: var(--fg); text-decoration: none; border-top: 1px solid var(--line); }
.artifacts-row:first-child { border-top: 0; }
.artifacts-row:hover { background: var(--fill); }
.artifacts-row-title { font-weight: 500; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.artifacts-row-meta { color: var(--faint); font-size: 12px; white-space: nowrap; }
.artifacts-tabs-wrap { min-width: 0; margin: 0 0 16px; }
.artifacts-tabs { display: flex; max-width: 100%; overflow-x: auto; border-bottom: thin solid var(--vera-border); }
.artifacts-tab { flex: 0 0 auto; max-width: 200px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; padding: 8px 12px; color: var(--vera-text); border-bottom: 2px solid transparent; }
.artifacts-tab[aria-selected="true"] { border-bottom-color: var(--vera-text); background: var(--vera-surface-selected); }
.artifacts-tab:focus-visible { outline: 2px solid var(--vera-text); outline-offset: -2px; }
.artifacts-tabs-more { color: var(--faint); font-size: 12px; }
.artifacts-body { font-size: 14px; line-height: 1.6; }
.pb { display: grid; grid-template-columns: minmax(0, 720px) 320px; column-gap: 36px; }
.artifacts-no-margin .pb { grid-template-columns: minmax(0, 720px); justify-content: center; }
.artifacts-no-margin .pb-margin { display: none; }
.pb.pb-wide, .artifacts-no-margin .pb.pb-wide { grid-template-columns: minmax(0, 1fr); }
.pb-wide .pb-margin { max-width: 720px; padding-left: 16px; }
.pb-body { align-self: start; min-width: 0; padding: 2px 0 2px 14px; border-left: 2px solid transparent; }
.pb-body img, .pb-body video { display: block; max-width: 100%; height: auto; margin: 8px 0; border-radius: var(--radius); }
.pb-body audio { display: block; width: 100%; max-width: 480px; margin: 8px 0; }
.pb-embed { display: block; width: 100%; height: 32px; border: 1px solid var(--line); border-radius: var(--vera-radius); background: transparent; }
.pb:hover .pb-body { border-left-color: var(--line-2); }
.pb-has-open .pb-body, .pb-has-open:hover .pb-body { border-left-color: var(--est); }
.pb-active .pb-body, .pb-active:hover .pb-body { border-left-color: var(--est); background: color-mix(in srgb, var(--est) 6%, transparent); }
.pb-margin { display: flex; flex-direction: column; gap: 8px; padding: 2px 0 10px; }
.pb-add { align-self: flex-start; display: inline-flex; align-items: center; justify-content: center; width: 26px; height: 26px; color: var(--muted); border: thin solid var(--vera-border-input); border-radius: var(--vera-radius); background: var(--vera-surface-input); opacity: 0; }
.pb-has-open .pb-add { display: none; }
.pb:hover .pb-add, .pb-add:focus-visible { opacity: 1; }
.pb-add:hover, .pb-add:focus-visible { color: var(--est); border-color: var(--est); outline: none; }
.pb-body > :first-child { margin-top: 0; }
.pb-body > :last-child { margin-bottom: 0; }
.pb-body h1 { font-size: 24px; font-weight: 600; line-height: 1.25; margin: 18px 0 10px; }
.pb-body h2 { font-size: 18px; font-weight: 600; margin: 22px 0 6px; }
.pb-body h3, .pb-body h4 { font-size: 15px; font-weight: 600; margin: 18px 0 4px; }
.pb-body p { margin: 8px 0; }
.pb-body ul, .pb-body ol { margin: 0; padding-left: 22px; }
.pb-list_item .pb-body li { margin: 2px 0; }
.pb-body code { background: var(--vera-surface-raised); padding: calc(var(--vera-space) * 0.375) calc(var(--vera-space) * 1.25); border-radius: var(--vera-radius-sm); font-family: var(--vera-font-code); font-size: 12.5px; }
.pb-body pre { background: var(--vera-surface-code); border: thin solid var(--vera-border); border-radius: var(--vera-radius-lg); padding: 10px 12px; overflow-x: auto; margin: 10px 0; font-family: var(--vera-font-code); }
.pb-body pre code { background: none; padding: 0; }
.pb-body blockquote { margin: 8px 0; padding-left: 12px; border-left: 2px solid var(--line-2); color: var(--muted); }
.pb-body a { color: var(--est); }
.pb-body table { display: block; width: max-content; max-width: 100%; overflow-x: auto; border-collapse: collapse; margin: 10px 0; }
.pb-body th, .pb-body td { border: 1px solid var(--line); padding: 4px 8px; text-align: left; vertical-align: top; }
.pb-body hr { border: 0; border-top: 1px solid var(--line); margin: 18px 0; }
.pt-thread { display: flex; align-items: flex-start; gap: 8px; font-size: 13px; line-height: 1.45; }
.pt-thread .artifacts-avatar { margin-top: 6px; width: 24px; height: 24px; font-size: 11px; }
.pt-thread-active .artifacts-avatar { box-shadow: 0 0 0 2px var(--est); }
.pt-closed { opacity: 0.7; }
.pt { position: relative; flex: 1; min-width: 0; background: var(--card); border: 1px solid var(--line); border-radius: var(--vera-radius-lg); padding: 8px 10px; }
.pt-head { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 8px; }
.pt-who { font-weight: 600; }
.pt-when { color: var(--faint); font-size: 12px; white-space: nowrap; }
.pt-badge { font-size: 11px; color: var(--muted); border: 1px solid var(--line-2); border-radius: var(--vera-radius-sm); padding: 0 6px; white-space: nowrap; }
.pt-quote { margin: 4px 0; color: var(--faint); font-size: 12px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.pt-quote-gone { text-decoration: line-through; }
.pt-body { white-space: pre-wrap; overflow-wrap: anywhere; }
.pt-actions { position: absolute; top: 4px; right: 4px; display: flex; gap: 2px; padding-left: 8px; border-radius: var(--vera-radius-sm); background: var(--card); opacity: 0; }
.pt:hover .pt-actions, .pt:focus-within .pt-actions { opacity: 1; }
.pt-action { color: var(--faint); font-size: 12px; padding: 2px 6px; border-radius: var(--vera-radius-sm); }
.pt-action:hover, .pt-action:focus-visible { color: var(--fg); background: var(--fill); outline: none; }
.pt-folded { display: flex; align-items: center; gap: 8px; width: 100%; text-align: left; color: var(--faint); padding: 5px 10px; margin-left: 32px; width: calc(100% - 32px); border-radius: var(--vera-radius); }
.pt-folded:hover { color: var(--muted); background: var(--fill); }
.pt-folded-label { color: var(--muted); white-space: nowrap; }
.pt-folded-text { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.pt-compose { display: flex; flex-direction: column; gap: 6px; border-color: var(--line-2); box-shadow: 0 8px 24px rgb(0 0 0 / 0.25); }
.pt-compose:focus-within { border-color: var(--est); }
.pt-context { display: flex; gap: 6px; min-width: 0; color: var(--faint); font-size: 12px; white-space: nowrap; }
.pt-context-artifact { flex: none; max-width: 40%; overflow: hidden; text-overflow: ellipsis; }
.pt-context-quote { overflow: hidden; text-overflow: ellipsis; }
.pt-input { width: 100%; resize: none; min-height: 40px; background: transparent; color: var(--fg); border: 0; padding: 0; font: inherit; field-sizing: content; max-height: 240px; }
.pt-input:focus { outline: none; }
.pt-foot { display: flex; align-items: center; gap: 8px; }
.pt-sendto { margin-right: auto; display: inline-flex; align-items: center; gap: 6px; color: var(--muted); font-size: 12px; cursor: pointer; }
.pt-sendto input { margin: 0; accent-color: var(--est); }
.pt-hint { color: var(--faint); font-size: 11px; }
.pt-note { margin-top: 4px; color: var(--bad); font-size: 12px; }
.pt-send { display: inline-flex; align-items: center; justify-content: center; width: 24px; height: 24px; background: var(--vera-text); color: var(--vera-accent-text); border-radius: 50%; }
.pt-send:disabled { background: var(--fill-2); color: var(--faint); cursor: default; }
.pt-send:not(:disabled):hover, .pt-send:focus-visible { filter: brightness(1.1); outline: none; }
@media (max-width: 1100px) {
    .pb, .artifacts-no-margin .pb { grid-template-columns: minmax(0, 1fr); }
    .pb-margin { padding-left: 16px; }
    .pb-margin:empty, .pb-margin:has(> .pb-add:only-child) { padding: 0; }
    .pb { position: relative; }
    .pb-body { margin-right: 34px; }
    .pb-wide .pb-body, .artifacts-no-margin .pb-body { margin-right: 0; }
    .pb-add { position: absolute; top: 0; right: 0; opacity: 1; }
    .artifacts-meta > :last-child { display: none; }
}
`;
