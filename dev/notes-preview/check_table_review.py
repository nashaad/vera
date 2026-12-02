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
            original="Title\n\n| Watch | Bearing |\n| --- | --- |\n| Dawn | 045° |\n"
            save(original)
            page.reload()
            page.get_by_role("button",name="Note menu").click()
            page.get_by_text("Show gutter changes",exact=True).click()
            save(original.replace("045","025"))
            cell=page.locator(".notes-table td").filter(has_text="045°")
            marker=cell.get_by_role("button",name="Review change here")
            marker.click()
            cell.get_by_role("button",name="Apply to draft").click()
            page.locator(".notes-table td").get_by_text("025°",exact=True).wait_for()
            assert page.locator(".cell-marker").count()==0
            browser.close()
    finally:
        server.terminate()
        server.wait()
