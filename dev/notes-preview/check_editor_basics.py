import os
from io import BytesIO
from PIL import Image, ImageColor
import subprocess
import tempfile
from playwright.sync_api import sync_playwright

source = ("Intro\n\n> [!note]\n> The lookout marked the reef on the chart.\n\n"
          "| Lookout | Bearing |\n| --- | --- |\n| Crow 01 | 045° |\n\n### Formatted table cells")
with tempfile.TemporaryDirectory() as folder, sync_playwright() as driver:
    server = subprocess.Popen(["bun","server.ts"], env=dict(os.environ,NOTES_DB=folder+"/trial.sqlite"),stdout=subprocess.PIPE,text=True)
    try:
        url = server.stdout.readline().strip()
        browser = driver.chromium.launch(channel="chrome")
        page = browser.new_page()
        page.add_init_script("localStorage.setItem('notes.autosave', '0')")
        def state():
            return page.request.get(url+"state").json()
        assert page.request.post(url+"save", headers={"Origin":url.rstrip("/")}, data={"baseRev":state()["headRev"],"text":source}).ok
        for width in (460, 1080):
            page.set_viewport_size({"width":width,"height":720})
            for word in ("The","lookout","reef","chart"):
                page.goto(url)
                coords = page.locator(".obs-callout-body").evaluate("""(el,word)=>{
                    const w=document.createTreeWalker(el,NodeFilter.SHOW_TEXT);
                    while(w.nextNode()){
                        const n=w.currentNode,i=n.textContent.indexOf(word);
                        if(i<0)continue;
                        const r=document.createRange();r.setStart(n,i);r.setEnd(n,i+word.length);
                        const b=r.getClientRects()[0];return [b.x+b.width/2,b.y+b.height/2];
                    }
                }""",word)
                page.mouse.dblclick(*coords)
                if word=="reef":
                    line=page.locator(".obs-callout-body")
                    tint=line.evaluate("el=>getComputedStyle(el).getPropertyValue('--vera-selection').trim()")
                    pixels=Image.open(BytesIO(line.screenshot())).convert("RGB")
                    assert sum(count for count,color in pixels.getcolors(pixels.width*pixels.height) if color==ImageColor.getrgb(tint))>24, ("callout highlight invisible",width)
                actual=page.evaluate("getSelection().toString()")
                assert actual==word,(width,word,actual)
        table=page.locator(".notes-table")
        table.locator("xpath=following-sibling::*[contains(@class,'cm-line')][1]").click(position={"x":4,"y":5})
        page.keyboard.press("Backspace")
        page.keyboard.press("Meta+s")
        page.get_by_text("Saved",exact=True).wait_for()
        assert state()["text"]==source.replace("045° |\n\n","045° |\n")
        assert table.is_visible()
        for shortcut, expected in [("Meta+b","**Intro**"),("Meta+i","*Intro*"),("Meta+a",None),("Shift+ArrowRight","I")]:
            assert page.request.post(url+"save",headers={"Origin":url.rstrip("/")},data={"baseRev":state()["headRev"],"text":source}).ok
            page.goto(url)
            line=page.locator(".cm-line").filter(has_text="Intro").first
            line.dblclick(position={"x":12,"y":8})
            if shortcut=="Shift+ArrowRight":page.keyboard.press("ArrowLeft")
            page.keyboard.press(shortcut)
            if shortcut in ("Meta+a","Shift+ArrowRight"):
                if word=="reef":
                    line=page.locator(".obs-callout-body")
                    tint=line.evaluate("el=>getComputedStyle(el).getPropertyValue('--vera-selection').trim()")
                    pixels=Image.open(BytesIO(line.screenshot())).convert("RGB")
                    assert sum(count for count,color in pixels.getcolors(pixels.width*pixels.height) if color==ImageColor.getrgb(tint))>24, ("callout highlight invisible",width)
                actual=page.evaluate("getSelection().toString()")
                passed=actual=="I" if expected else "Intro" in actual and "Formatted table cells" in actual
            else:
                page.keyboard.press("Meta+s")
                page.get_by_text("Saved",exact=True).wait_for()
                passed=state()["text"].splitlines()[0]==expected
            assert passed,shortcut
        browser.close()
    finally:
        server.terminate()
        server.wait()
