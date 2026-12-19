import os, subprocess, tempfile
from playwright.sync_api import sync_playwright
with tempfile.TemporaryDirectory() as folder:
    server = subprocess.Popen(["bun", "server.ts"], env=dict(os.environ, NOTES_DB=folder+"/notes.sqlite"), stdout=subprocess.PIPE,text=True)
    try:
        url = server.stdout.readline().strip()
        with sync_playwright() as w:
            browser=w.chromium.launch(channel="chrome")
            page=browser.new_page(viewport={"width":460,"height":650})
            page.context.grant_permissions(["clipboard-read","clipboard-write"],origin=url.rstrip("/"))
            page.set_default_timeout(5000)
            page.goto(url)
            def save(text):
                state=page.request.get(url+"state").json()
                assert page.request.post(url+"save",headers={"Origin":url.rstrip("/")},data={"baseRev":state["headRev"],"text":text}).ok
            save("# Log\n\n**Port watch**, *light fog*, and ==shoal ahead==. The navigator followed the buoy past [[#Watch log|the watch log]] in the dark.\n\nThe next paragraph ends here.\n\n## Watch log")
            page.reload()
            line=page.locator(".cm-line").filter(has_text="Port watch")
            page.get_by_role("button",name="Note menu").click()
            page.get_by_label("Theme").select_option("vera-purple")
            page.get_by_role("button",name="Note menu").click()
            start=line.bounding_box()
            end=page.locator(".cm-line").filter(has_text="The next paragraph").bounding_box()
            page.mouse.move(start["x"]+8,start["y"]+10)
            page.mouse.down()

            page.mouse.move(end["x"]+155,end["y"]+10,steps=18)
            assert page.locator("#popup button").count()==0
            assert page.evaluate('CSS.highlights.has("notes-drag")')
            assert abs(page.locator(".cm-line").filter(has_text="The next paragraph").bounding_box()["y"]-end["y"])<1
            page.mouse.up()
            selection=page.evaluate("getSelection().toString()")
            assert "navigator" in selection and "next" in selection, selection
            page.get_by_role("button",name="Bold",exact=True).wait_for()
            from PIL import Image, ImageColor
            from io import BytesIO
            tint=page.locator("html").evaluate("el=>getComputedStyle(el).getPropertyValue('--vera-selection').trim()")
            pixels=Image.open(BytesIO(page.screenshot())).convert("RGB")
            assert sum(count for count,color in pixels.getcolors(pixels.width*pixels.height) if color==ImageColor.getrgb(tint))>100
            bold = page.get_by_role("button", name="Bold", exact=True)
            toolbar = bold.bounding_box()
            page.mouse.move(toolbar["x"]+5, toolbar["y"]+5, steps=12)
            assert bold.is_visible()
            page.mouse.move(1, 648, steps=10)
            bold.wait_for(state="hidden")
            assert page.evaluate("getSelection().toString()") == selection
            for word in ("navigator", "Port", "fog"):
                page.reload()
                line.wait_for()
                rect = line.evaluate("""(line,word)=>{
                    const nodes=document.createTreeWalker(line,NodeFilter.SHOW_TEXT);
                    while(nodes.nextNode()){
                        const n=nodes.currentNode, start=n.textContent.indexOf(word);
                        if(start<0)continue;
                        const r=document.createRange();
                        r.setStart(n,start);r.setEnd(n,start+word.length);
                        const b=r.getBoundingClientRect();return [b.x+b.width/2,b.y+b.height/2];
                    }
                }""",word)
                page.mouse.dblclick(*rect)
                assert page.evaluate("getSelection().toString()")==word,word
            from pathlib import Path
            save(Path("kitchen-sink.md").read_text().split("## Callout gallery")[0])
            page.reload()
            page.locator(".cm-content").wait_for()
            page.evaluate("window.scrollTo(0,document.body.scrollHeight*.52)")
            cell=page.locator(".notes-column").last.locator("p").last
            cell.scroll_into_view_if_needed()
            rect=cell.bounding_box()
            page.mouse.move(rect["x"]+2,rect["y"]+8)
            page.mouse.down()
            page.mouse.move(rect["x"]+95,rect["y"]+8,steps=12)
            page.mouse.up()
            assert page.evaluate("getSelection().toString().length")>3
            lower=page.locator(".cm-line").filter(has_text="The dusk watch counted")
            page.evaluate("window.scrollTo(0,document.body.scrollHeight*.85)")
            lower.scroll_into_view_if_needed()
            rect=lower.bounding_box()
            page.mouse.move(rect["x"]+3,rect["y"]+10)
            page.mouse.down()
            page.mouse.move(rect["x"]+120,rect["y"]+10,steps=15)
            page.mouse.up()
            selected=page.evaluate("getSelection().toString()")
            assert "dusk" in selected
            page.keyboard.press("Meta+c")
            assert page.evaluate("navigator.clipboard.readText()")==selected
            assert page.locator(".block-rail,[aria-label='Drag block']").count()==0
            plus=page.get_by_role("button",name="Insert block")
            plus.click()
            page.get_by_role("menuitem",name="Heading 1",exact=True).wait_for()
            browser.close()
    finally:
        server.terminate()
        server.wait()
