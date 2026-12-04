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
            from pathlib import Path
            gallery=Path("callout-gallery.md").read_text().split("## Obsidian syntax samples")[0]
            save(gallery)
            page.reload()
            page.set_viewport_size({"width":900,"height":2000})
            labels=page.locator(".obs-callout-title")
            assert labels.count()==13
            def verify_folds(scope):
                folds=scope.locator("details.note-callout")
                assert folds.count()==2
                assert folds.first.evaluate("el=>el.open")
                assert not folds.last.evaluate("el=>el.open")
                folds.last.locator("summary").click()
                assert folds.last.evaluate("el=>el.open")
                folds.first.locator("summary").focus()
                page.keyboard.press("Enter")
                assert not folds.first.evaluate("el=>el.open")
            verify_folds(page.locator(".cm-content"))
            page.get_by_role("button",name="Note menu").click()
            page.get_by_text("Reading view",exact=True).click()
            cards=page.locator("article .note-callout")
            assert cards.count()==15
            verify_folds(page.locator("article.reading"))
            page.locator("article.reading").screenshot(path="callout-gallery.png")
            browser.close()
    finally:
        server.terminate()
        server.wait()
