const dl = "/tmp/feed/dl";
Bun.serve({
  port: 443,
  hostname: "0.0.0.0",
  tls: { cert: await Bun.file("/tmp/feed/cert.pem").text(), key: await Bun.file("/tmp/feed/key.pem").text() },
  async fetch(req) {
    const url = new URL(req.url);
    console.log(req.method, url.pathname + url.search);
    if (url.pathname.startsWith("/repos/nashaad/vera/releases")) {
      const all = [
        { tag_name: "v0.1.0-alpha.8", draft: false, prerelease: true, body: "cut fixture next" },
        { tag_name: "v0.1.0-alpha.7", draft: false, prerelease: true, body: "cut fixture: two pointers, factory, self-check" },
        { tag_name: "v0.1.0-alpha.6", draft: false, prerelease: true, body: "broken fixture (test only)" },
        { tag_name: "v0.1.0-alpha.5", draft: false, prerelease: true, body: "fixture newer release (test only)" },
        { tag_name: "v0.1.0-alpha.4", draft: false, prerelease: true, body: "feed test release" },
      ];
      const n = url.searchParams.get("per_page") === "1" ? 1 : all.length;
      return Response.json(all.slice(0, n));
    }
    const m = /^\/nashaad\/vera\/releases\/download\/([^/]+)\/([^/]+)$/.exec(url.pathname);
    if (m) {
      const f = Bun.file(`${dl}/${m[1]}/${m[2]}`);
      if (await f.exists()) return new Response(f);
    }
    return new Response("not found", { status: 404 });
  },
});
console.log("feed up");
