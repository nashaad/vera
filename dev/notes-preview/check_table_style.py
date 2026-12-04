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
            save("Title\n\n| Column A | Column B |\n| --- | --- |\n|  |  |\n")
            page.reload()
            for selector in [".notes-table", ".reading"]:
                if selector==".reading":
                    page.get_by_role("button",name="Note menu").click()
                    page.get_by_text("Reading view",exact=True).click()
                cell=page.locator(selector+" td").first
                cell.wait_for()
                assert cell.evaluate("el=>[el,el.closest('table').querySelector('th')].every(c=>{const s=getComputedStyle(c);return s.borderBottomWidth==='1px' && [s.borderLeftWidth,s.borderRightWidth,s.borderTopWidth].every(w=>w==='0px')})")
                assert cell.bounding_box()["height"]>=28
            browser.close()
    finally:
        server.terminate()
        server.wait()
