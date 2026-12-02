import os, subprocess, tempfile
from playwright.sync_api import sync_playwright
with tempfile.TemporaryDirectory() as folder:
    server = subprocess.Popen(["bun", "server.ts"], env=dict(os.environ, NOTES_DB=folder+"/notes.sqlite"), stdout=subprocess.PIPE,text=True)
    try:
        url = server.stdout.readline().strip()
        with sync_playwright() as w:
            browser=w.chromium.launch(channel="chrome")
            page=browser.new_page(viewport={"width":460,"height":650})
            page.set_default_timeout(5000)
            page.goto(url)
            def save(text):
                state=page.request.get(url+"state").json()
                assert page.request.post(url+"save",headers={"Origin":url.rstrip("/")},data={"baseRev":state["headRev"],"text":text}).ok
            save("# Log\n\n==shoal ahead== and [[#Watch log|Jump to the watch log]]\n\n> [!warning]\n> Keep to port.\n\n## Watch log")
            page.reload()
            for theme in ["dark","light"]:
                page.get_by_role("button",name="Note menu").click()
                page.get_by_label("Theme").select_option(theme)
                page.get_by_role("button",name="Note menu").click()
                assert page.locator(".note-highlight").inner_text()=="shoal ahead"
                title=page.locator(".obs-callout-title")
                assert title.inner_text().strip()=="Warning",title.inner_text()
                title.click()
                assert "[!warning]" in title.inner_text()

                page.locator("a[data-note-heading]").click()
                assert "Watch log" in page.locator(".cm-activeLine").inner_text()
            page.get_by_role("button",name="Note menu").click()
            page.get_by_text("Reading view",exact=True).click()
            assert page.locator("article mark").inner_text()=="shoal ahead"
            assert page.locator("article .note-callout").count()==1
            page.locator("article a[data-note-heading]").click()
            browser.close()
    finally:
        server.terminate()
        server.wait()
