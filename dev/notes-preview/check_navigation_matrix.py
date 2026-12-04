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
            cases=["**bold**","==highlight==","`code`","[[#Watch|log]]","> [!warning]","é 🐦 xyz","a\n\nb"]
            for text in cases:
                original="Start\n"+text+"\nEnd"
                save(original)
                page.reload()
                page.locator(".cm-line").filter(has_text="Start").click()
                page.keyboard.press("Home")
                clusters=list("Start\n")+list(text.replace("é","é"))+list("\nEnd")
                clusters=["é" if c=="é" else c for c in clusters]
                offset=0
                for i,c in enumerate(clusters):
                    page.keyboard.press("ArrowRight")
                    offset+=len(c)
                    if i in (5,len(clusters)//2,len(clusters)-1):
                        page.keyboard.insert_text("X")
                        page.keyboard.press("Meta+s")
                        expected=original[:offset]+"X"+original[offset:]
                        page.wait_for_function("async expected=>(await (await fetch('/state')).json()).text===expected",arg=expected,timeout=2500)
                        page.keyboard.press("Backspace")
                for _ in clusters:page.keyboard.press("ArrowLeft")
                page.keyboard.insert_text("Y")
                page.keyboard.press("Meta+s")
                page.wait_for_function("async expected=>(await (await fetch('/state')).json()).text===expected",arg="Y"+original,timeout=2500)
            sample="Start\n\n> [!col]\n>> [!col-md]\n>> See [[#Navigator’s sketch|Reef chart]].\n>\n>> [!col-md]\n>> Second column\n\n### Navigator’s sketch\n\nEnd"
            save(sample)
            page.reload()
            page.locator(".notes-column").get_by_role("link",name="Reef chart").click()
            assert "Navigator’s sketch" in page.locator(".cm-activeLine").inner_text()
            assert page.url==url
            browser.close()
    finally:
        server.terminate()
        server.wait()
