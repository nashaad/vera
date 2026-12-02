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
            original="Heading\n\n> [!warning]\n> Keep to port.\n\nEnd"
            save(original)
            page.reload()
            title=page.locator(".obs-callout-title")
            title.click()
            page.keyboard.press("Home")
            for direction in ["ArrowRight","ArrowLeft"]:
                positions=range(len(original.splitlines()[2])+1) if direction=="ArrowRight" else reversed(range(len(original.splitlines()[2])+1))
                for pos in positions:
                    page.keyboard.insert_text("X")
                    assert page.locator(".cm-activeLine").text_content()==original.splitlines()[2][:pos]+"X"+original.splitlines()[2][pos:],(pos,page.locator(".cm-activeLine").text_content())
                    page.keyboard.press("Backspace")
                    if (direction=="ArrowRight" and pos<len(original.splitlines()[2])) or (direction=="ArrowLeft" and pos>0):
                        page.keyboard.press(direction)
            page.context.grant_permissions(["clipboard-read","clipboard-write"],origin=url.rstrip("/"))
            for _ in range(original.splitlines()[2].index("]")):page.keyboard.press("ArrowRight")
            page.keyboard.press("Alt+Shift+ArrowLeft")
            page.keyboard.press("Meta+c")
            assert page.evaluate("navigator.clipboard.readText()")=="warning"
            page.keyboard.press("Alt+Shift+ArrowRight")
            page.keyboard.press("ArrowRight")
            page.keyboard.press("Alt+Shift+ArrowLeft")
            page.keyboard.press("Meta+c")
            assert page.evaluate("navigator.clipboard.readText()")=="warning]"
            browser.close()
    finally:
        server.terminate()
        server.wait()
