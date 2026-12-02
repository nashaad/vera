import os, subprocess, tempfile
from playwright.sync_api import sync_playwright
with tempfile.TemporaryDirectory() as folder:
    server = subprocess.Popen(["bun", "server.ts"], env=dict(os.environ, NOTES_DB=folder+"/notes.sqlite"), stdout=subprocess.PIPE,text=True)
    try:
        url = server.stdout.readline().strip()
        with sync_playwright() as w:
            browser=w.chromium.launch(channel="chrome")
            page=browser.new_page(viewport={"width":460,"height":650})
            page.on("pageerror",lambda e:print(str(e)[:250],flush=True))
            page.set_default_timeout(5000)
            page.goto(url)
            def save(text):
                state=page.request.get(url+"state").json()
                assert page.request.post(url+"save",headers={"Origin":url.rstrip("/")},data={"baseRev":state["headRev"],"text":text}).ok
            from pathlib import Path
            save(Path("kitchen-sink.md").read_text().split("## Callout gallery")[0])
            page.reload()
            page.evaluate("window.scrollTo(0,document.body.scrollHeight*.76)")
            end=page.locator(".cm-line.obs-callout-body").last
            end.scroll_into_view_if_needed()
            end.click(position={"x":16,"y":3})
            page.keyboard.press("ArrowUp")
            line=page.locator(".cm-activeLine").inner_text()
            assert "warning" in line.lower(),line
            lines=["Line "+str(i) for i in range(100)]
            lines+=["## Heading","Line after heading","Wrapped words "*24,"Last paragraph"]
            save("\n".join(lines))
            page.reload()
            page.locator(".cm-content").wait_for();page.evaluate("window.scrollTo(0,document.body.scrollHeight)")
            for text,expected in [("Line 98","Line 97"),("Heading","Line 99"),("Line after heading","Heading")]:
                page.locator(".cm-line").filter(has_text=text).first.click()
                page.keyboard.press("ArrowUp")
                assert expected in page.locator(".cm-activeLine").inner_text()
                assert page.evaluate("window.scrollY")>500
            wrap=page.locator(".cm-line").filter(has_text="Wrapped words")
            wrap.click()
            def caret_y():
                return page.evaluate("""()=>{let s=getSelection();let r=s.getRangeAt(0).cloneRange();return r.getBoundingClientRect().top}""")
            y=caret_y()
            page.keyboard.press("ArrowUp")
            assert "Wrapped words" in page.locator(".cm-activeLine").inner_text()
            assert caret_y()<y
            assert page.evaluate("window.scrollY")>500
            browser.close()
    finally:
        server.terminate()
        server.wait()
