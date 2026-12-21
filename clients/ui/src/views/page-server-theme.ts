import { ALL_TOKENS } from "../theme/tokens.ts";

const CHANNEL = "vera-page-server-theme-v1";
const FALLBACK_MS = 300;

interface ThemeSnapshot {
    readonly tokens: Record<string, string>;
    readonly scheme: string;
    readonly density: string;
    readonly reduceMotion: string;
}

interface FrameRegistration {
    readonly frame: HTMLIFrameElement;
    readonly origin: string;
    timer?: number;
    serial: number;
    signature: string;
}

export interface PageServerThemeRegistration {
    readonly loaded: () => void;
    readonly dispose: () => void;
}

export class PageServerThemeController {
    private readonly frames = new Set<FrameRegistration>();
    private readonly observer: MutationObserver;
    private scheduled: number | undefined;
    private serial = 0;

    constructor(
        private readonly target: Window,
        private readonly document: Document,
        private readonly onEmpty: () => void,
        makeObserver: (callback: MutationCallback) => MutationObserver = (callback) => new MutationObserver(callback),
    ) {
        this.observer = makeObserver(() => this.schedule());
        this.observer.observe(document.documentElement, {
            attributes: true,
            attributeFilter: ["style", "data-color-scheme", "data-density", "data-reduce-motion"],
        });
        target.addEventListener("message", this.receive);
        document.addEventListener("visibilitychange", this.visibilityChanged);
    }

    attach(frame: HTMLIFrameElement, origin: string): PageServerThemeRegistration {
        const registration: FrameRegistration = { frame, origin, serial: 0, signature: "" };
        this.frames.add(registration);
        this.hideUntilTheme(registration);
        this.send(registration, this.snapshot(), true);
        let attached = true;
        return {
            loaded: () => {
                if (attached) this.send(registration, this.snapshot(), true);
            },
            dispose: () => {
                if (!attached) return;
                attached = false;
                this.target.clearTimeout(registration.timer);
                registration.frame.removeAttribute("data-page-server-theme-pending");
                this.frames.delete(registration);
                if (this.frames.size === 0) this.dispose();
            },
        };
    }

    private snapshot(): ThemeSnapshot {
        const root = this.document.documentElement;
        const tokens: Record<string, string> = {};
        for (const token of ALL_TOKENS) {
            const name = `--vera-${token}`;
            tokens[name] = root.style.getPropertyValue(name);
        }
        return {
            tokens,
            scheme: root.getAttribute("data-color-scheme") ?? "dark",
            density: root.getAttribute("data-density") ?? "default",
            reduceMotion: root.getAttribute("data-reduce-motion") ?? "false",
        };
    }

    private valid(registration: FrameRegistration): boolean {
        return registration.frame.isConnected && registration.frame.closest("[hidden]") === null
            && this.document.visibilityState !== "hidden";
    }

    private hideUntilTheme(registration: FrameRegistration): void {
        this.target.clearTimeout(registration.timer);
        registration.frame.setAttribute("data-page-server-theme-pending", "");
        registration.timer = this.target.setTimeout(() => {
            registration.timer = undefined;
            registration.frame.removeAttribute("data-page-server-theme-pending");
        }, FALLBACK_MS);
    }

    private send(registration: FrameRegistration, theme: ThemeSnapshot, force = false): void {
        if (!this.valid(registration)) return;
        const child = registration.frame.contentWindow;
        if (child === null) return;
        const signature = JSON.stringify(theme);
        if (!force && registration.signature === signature) return;
        const serial = ++this.serial;
        registration.serial = serial;
        registration.signature = signature;
        child.postMessage({ channel: CHANNEL, kind: "theme", serial, ...theme }, registration.origin);
    }

    private schedule(): void {
        if (this.scheduled !== undefined || this.document.visibilityState === "hidden") return;
        this.scheduled = this.target.requestAnimationFrame(() => {
            this.scheduled = undefined;
            const theme = this.snapshot();
            for (const registration of this.frames) this.send(registration, theme);
        });
    }

    private readonly receive = (event: MessageEvent): void => {
        const message = event.data;
        if (typeof message !== "object" || message === null || Array.isArray(message) || message.channel !== CHANNEL) return;
        for (const registration of this.frames) {
            if (!this.valid(registration) || event.source !== registration.frame.contentWindow || event.origin !== registration.origin) continue;
            if (message.kind === "available") {
                this.send(registration, this.snapshot(), true);
            } else if (message.kind === "applied" && message.serial === registration.serial && registration.serial !== 0) {
                const theme = this.snapshot();
                if (JSON.stringify(theme) !== registration.signature) {
                    this.send(registration, theme, true);
                    return;
                }
                this.target.clearTimeout(registration.timer);
                registration.timer = undefined;
                registration.frame.removeAttribute("data-page-server-theme-pending");
            }
            return;
        }
    };

    private readonly visibilityChanged = (): void => {
        if (this.document.visibilityState === "hidden") return;
        const theme = this.snapshot();
        for (const registration of this.frames) {
            if (!this.valid(registration)) continue;
            this.hideUntilTheme(registration);
            this.send(registration, theme, true);
        }
    };

    private dispose(): void {
        this.observer.disconnect();
        this.target.removeEventListener("message", this.receive);
        this.document.removeEventListener("visibilitychange", this.visibilityChanged);
        if (this.scheduled !== undefined) this.target.cancelAnimationFrame(this.scheduled);
        this.scheduled = undefined;
        this.onEmpty();
    }
}

let controller: PageServerThemeController | undefined;

export function attachPageServerTheme(frame: HTMLIFrameElement, pageServerUrl: string): PageServerThemeRegistration {
    controller ??= new PageServerThemeController(window, document, () => { controller = undefined; });
    return controller.attach(frame, new URL(pageServerUrl).origin);
}
