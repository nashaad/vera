import os, subprocess, tempfile
from playwright.sync_api import sync_playwright
with tempfile.TemporaryDirectory() as folder:
    server = subprocess.Popen(["bun", "server.ts"], env=dict(os.environ, NOTES_DB=folder+"/notes.sqlite"), stdout=subprocess.PIPE,text=True)
    try:
        url = server.stdout.readline().strip()
        with sync_playwright() as w:
            browser=w.chromium.launch(channel="chrome")
            page=browser.new_page(viewport={"width":960,"height":650})
            page.set_default_timeout(5000)
            page.on("pageerror",lambda error:print(str(error)[:500]))
            page.on("console",lambda msg: print(msg.text[:350]) if msg.type=="error" else None)
            page.goto(url)
            def save(text):
                state=page.request.get(url+"state").json()
                assert page.request.post(url+"save",headers={"Origin":url.rstrip("/")},data={"baseRev":state["headRev"],"text":text}).ok
            from pathlib import Path
            source=Path("formatted-table.md").read_text()+"\n## Watch log\n"
            save(source)
            page.reload()
            for reading in [False,True]:
                if reading:
                    page.get_by_role("button",name="Note menu").click()
                    page.get_by_text("Reading view",exact=True).click()
                table=page.locator(("article.reading" if reading else ".notes-table")+" table")
                table.locator("th").first.wait_for()
                assert table.locator("th").count()==3
                assert table.locator("td strong").inner_text()=="Port"
                assert table.locator("td em").inner_text()=="light fog"
                assert table.locator("td a").inner_text()=="Lookout’s watch"
                img=table.locator("td img")
                assert img.evaluate("async el=>{await el.decode();return el.getAttribute('width')==='200' && el.naturalWidth>0 && el.width<=200}")
                assert table.locator("td").nth(2).evaluate("el=>getComputedStyle(el).textAlign")=="right"
                table.locator("td a").click()
                if not reading:assert "Watch log" in page.locator(".cm-activeLine").inner_text()
            assert page.request.get(url+"state").json()["text"]==source
            browser.close()
    finally:
        server.terminate()
        server.wait()
