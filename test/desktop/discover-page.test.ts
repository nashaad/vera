import { expect, test } from "bun:test";
import type { VeraAnnexPageApi, VeraAnnexRouteHandler } from "../../src/sdk/annex-pages.ts";
import { activatePage } from "../../extensions/discover/page-server.ts";

test("Discover serves a self-contained page with a restrictive CSP", async () => {
    const routes = new Map<string, VeraAnnexRouteHandler>();
    activatePage({ route: (path: string, handler: VeraAnnexRouteHandler) => { routes.set(path, handler); } } as VeraAnnexPageApi);
    const route = routes.get("view");
    expect(route).toBeDefined();
    const url = new URL("http://localhost/x/vera.discover/discover/api/view");
    const response = await route!(new Request(url), url);
    const html = await response.text();
    const csp = response.headers.get("content-security-policy") ?? "";
    expect(csp).toContain("default-src 'none'");
    expect(csp).toContain("script-src 'nonce-");
    expect(csp).not.toContain("unsafe-inline");
    expect(html).toContain("Example comparison");
    expect(html).toContain("Earlier posts");
    expect(html).toContain("Read the post");
    expect(html).toContain("Extension");
    expect(html).toContain("--discover-bg");
    expect(html).not.toContain('class="share"');
    expect(html).not.toContain(">Personalize…<");
    expect(html).not.toContain("Add to chat");
    expect(html).not.toContain("vera-pane-context-v1");
});
