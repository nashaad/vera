import os
import argparse
import tempfile
import subprocess
from io import BytesIO
from PIL import Image, ImageColor
from playwright.sync_api import sync_playwright
from selection_fixtures import cases, hit

fixtures = dict(cases)
fixtures.update({f"heading {i}":"#"*i+" Crow" for i in (1,2,4,5,6)})
fixtures.update({"bold":"**Crow**","italic":"*Crow*","completed task":"- [x] Crow",
                 "definition":"Bird\n: Crow","block id":"Crow ^perch","comment":"%%Crow%%",
                 "subscript":"H~Crow~","superscript":"A^Crow^","wrapped paragraph":"Crow " + "lookout "*22})
parser=argparse.ArgumentParser()
parser.add_argument("--width",type=int,default=460)
args=parser.parse_args()
with tempfile.TemporaryDirectory() as tmp, sync_playwright() as pw:
    srv=subprocess.Popen(["bun","server.ts"],stdout=subprocess.PIPE,text=True,env=dict(os.environ,NOTES_DB=tmp+"/trial.sqlite"))
    gaps=[]
    try:
        url=srv.stdout.readline().strip()
        browser=pw.chromium.launch(channel="chrome")
        page=browser.new_page(viewport={"width":args.width,"height":710})
        page.context.grant_permissions(["clipboard-read","clipboard-write"],origin=url.rstrip("/"))
        def copied():
            page.evaluate("navigator.clipboard.writeText('sentinel')")
            page.keyboard.press("Meta+c")
            return page.evaluate("navigator.clipboard.readText()")
        for name,block in fixtures.items():
            source="Start\n\n"+block+"\n\nEnd"
            rev=page.request.get(url+"state").json()["headRev"]
            assert page.request.post(url+"save",headers={"Origin":url.rstrip("/")},data={"baseRev":rev,"text":source}).ok
            result=[]
            page.goto(url);page.locator(".cm-content").wait_for()
            if name in ("cell","header"):
                page.locator(".notes-table :is(td,th)").filter(has_text="Crow").click()
                page.get_by_label("Edit table cell").dblclick(position={"x":10,"y":10})
            else:
                pos=hit(page)
                if pos:page.mouse.dblclick(*pos)
            if name in ("image","divider"):result.append("object")
            else:
                value=copied()
                if value!="Crow":result.append("word gap")
                else:
                    rect=page.evaluate("""()=>{const e=document.activeElement;
                      const r=e.tagName==='INPUT'?e.getBoundingClientRect():getSelection().getRangeAt(0).getBoundingClientRect();
                      return {x:r.x+scrollX,y:r.y+scrollY,width:r.width,height:r.height}}""")
                    color=page.evaluate("getComputedStyle(document.documentElement).getPropertyValue('--vera-selection').trim()")
                    img=Image.open(BytesIO(page.screenshot(clip=rect))).convert("RGB")
                    result.append("visible" if sum(n for n,c in img.getcolors(img.width*img.height) if c==ImageColor.getrgb(color))>6 else "theme highlight unverified")
                    page.keyboard.press("ArrowLeft")
                    page.keyboard.press("Shift+ArrowRight")
                    assert copied()=="C",(name,"extend one")
                    page.keyboard.press("Shift+ArrowRight")
                    assert copied()=="Cr",(name,"extend two")
                    page.keyboard.press("Shift+ArrowLeft")
                    assert copied()=="C",(name,"shrink")
                    page.keyboard.press("ArrowRight")
                    assert page.evaluate("""()=>document.activeElement.tagName==='INPUT'?document.activeElement.selectionStart===document.activeElement.selectionEnd:getSelection().isCollapsed"""),name
            for label,arrow in (("Start","Down"),("End","Up")):
                page.goto(url)
                line=page.locator(".cm-line").filter(has_text=label).first
                line.click(position={"x":2,"y":6});page.keyboard.press("Meta+ArrowLeft")
                for _ in range(2):page.keyboard.press("Shift+Arrow"+arrow)
                value=copied()
                expected="Start\n\n" if label=="Start" else block.splitlines()[-1]+"\n\n"
                if name=="wrapped paragraph" and label=="End" and value.strip() and expected.endswith(value) and value.count("\n")==2:
                    expected=value
                result.append("edge pass" if value==expected else "edge mismatch")
                if value!=expected:gaps.append((name,arrow,repr(value)[:95]))
            page.goto(url)
            start=page.locator(".cm-line").filter(has_text="Start").first
            end=page.locator(".cm-line").filter(has_text="End").last
            a=start.bounding_box();b=end.bounding_box()
            page.mouse.move(a["x"]+1,a["y"]+5);page.mouse.down()
            page.mouse.move(b["x"]+1,b["y"]+5,steps=20);page.mouse.up()
            result.append("drag pass" if copied()==source[:-3] else "drag mismatch")
            for gesture in ("reverse drag","shift click","reverse shift click"):
                page.goto(url)
                a=start.bounding_box();b=end.bounding_box()
                if gesture.startswith("reverse"):a,b=b,a
                x,y=a["x"]+1,a["y"]+5
                destx,desty=b["x"]+1,b["y"]+5
                if gesture=="reverse drag":
                    page.mouse.move(x,y);page.mouse.down()
                    page.mouse.move(destx,desty,steps=15);page.mouse.up()
                else:
                    page.mouse.click(x,y)
                    page.keyboard.down("Shift")
                    page.mouse.click(destx,desty)
                    page.keyboard.up("Shift")
                value=copied()
                if value!=source[:-3]:gaps.append((name,gesture,repr(value)[:100]))
            print(name,*result,sep=" | ",flush=True)
            assert result==["object" if name in ("image","divider") else "visible","edge pass","edge pass","drag pass"],(name,result,gaps)
        print("Gesture gaps:",gaps,flush=True)
        assert not gaps,gaps
        browser.close()
    finally:
        srv.terminate();srv.wait()
