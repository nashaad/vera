import os
import subprocess
import tempfile
from playwright.sync_api import sync_playwright

prefix="Intro\n\n> [!note]\n> Quartermaster\n\n"
columns="> [!col]\n>> [!col-md]\n>> Left column\n>\n>> [!col-md]\n>> Right column"
source=prefix+columns+"\n\nAfter"
with tempfile.TemporaryDirectory() as tmp, sync_playwright() as pw:
    srv=subprocess.Popen(["bun","server.ts"],stdout=subprocess.PIPE,text=True,env=dict(os.environ,NOTES_DB=tmp+"/trial.sqlite"))
    try:
        url=srv.stdout.readline().strip()
        browser=pw.chromium.launch(channel="chrome")
        page=browser.new_page()
        rev=page.request.get(url+"state").json()["headRev"]
        assert page.request.post(url+"save",headers={"Origin":url.rstrip("/")},data={"baseRev":rev,"text":source}).ok
        for width in (460,1080):
            page.set_viewport_size({"width":width,"height":700})
            page.goto(url)
            blank=page.locator(".cm-line").filter(has_text=__import__("re").compile("^$")).last
            blank.click(position={"x":2,"y":5})
            page.keyboard.press("ArrowUp")
            assert "Right column" in page.locator(".cm-activeLine").inner_text()
            for count in (1,2,3):
                page.keyboard.press("Shift+ArrowUp")
                actual=page.evaluate("getSelection().toString()")
                assert actual.count("\n")==count and "Intro" not in actual,(width,count,actual)
            page.keyboard.press("Shift+ArrowDown")
            assert page.evaluate("getSelection().toString()").count("\n")==2
        browser.close()
    finally:
        srv.terminate()
        srv.wait()
