import { expect, test } from "bun:test";
import type { VeraAnnexPageApi, VeraAnnexRouteHandler } from "../../src/sdk/annex-pages.ts";
import { activatePage } from "../../extensions/discover/page-server.ts";

async function servePage() {
    const routes = new Map<string, VeraAnnexRouteHandler>();
    activatePage({ route: (path: string, handler: VeraAnnexRouteHandler) => { routes.set(path, handler); } } as VeraAnnexPageApi);
    const route = routes.get("view");
    expect(route).toBeDefined();
    const url = new URL("http://localhost/x/vera.discover/discover/api/view");
    const response = await route!(new Request(url), url);
    return { response, html: await response.text() };
}

test("Discover serves a self-contained page with a restrictive CSP", async () => {
    const { response, html } = await servePage();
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

test("the page can make no outbound request", async () => {
    const { html } = await servePage();
    const csp = html.match(/content-security-policy" content="([^"]*)"/i)?.[1] ?? "";
    // default-src 'none' is the only rule that can stop fetch, sockets, images, fonts and frames;
    // a directive that allows one of them would show up as an addition it did not have before.
    expect(csp).toContain("default-src 'none'");
    expect(csp).not.toMatch(/\b(?:connect-src|img-src|font-src|media-src|frame-src|worker-src|child-src|manifest-src)\b/);
    // A subresource would need a src= or href= outside the inline nonce'd script and style.
    const body = html.replace(/<script nonce="[^"]*">[\s\S]*?<\/script>/, "").replace(/<style nonce="[^"]*">[\s\S]*?<\/style>/, "");
    expect(body).not.toMatch(/\ssrc=/);
    expect(body).not.toMatch(/<link\b/);
});

test("the page script makes no outbound request of its own", async () => {
    const client = await Bun.file(new URL("../../extensions/discover/client.js", import.meta.url)).text();
    for (const primitive of ["fetch(", "XMLHttpRequest", "WebSocket", "EventSource", "sendBeacon", "importScripts", "new Image("]) {
        expect(client).not.toContain(primitive);
    }
});
