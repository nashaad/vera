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
            definition=": The lookout’s perch. Also where the spoons keep turning up."
            save("Crow’s nest\n"+definition+"\n\nNext paragraph\n\nEnd of document")
            page.reload()
            row=page.locator(".cm-line").filter(has_text="The lookout")
            rect=row.bounding_box()
            row.click(position={"x":3,"y":rect["height"]-7})
            page.keyboard.press("Meta+ArrowRight")
            page.keyboard.insert_text("HERE")
            assert row.inner_text()==definition+"HERE",row.inner_text()
            assert page.get_by_text("End of document",exact=True).count()==1
            browser.close()
    finally:
        server.terminate()
        server.wait()
