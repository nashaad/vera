"""Exercise the visible target and compare the whole persisted fixture after each shortcut."""
import os
import subprocess
import tempfile
from playwright.sync_api import sync_playwright

from selection_fixtures import cases, hit
with tempfile.TemporaryDirectory() as tmp, sync_playwright() as pw:
    srv=subprocess.Popen(["bun","server.ts"],stdout=subprocess.PIPE,text=True,env=dict(os.environ,NOTES_DB=tmp+"/trial.db"))
    try:
        url=srv.stdout.readline().strip()
        browser=pw.chromium.launch(channel="chrome")
        page=browser.new_page()
        page.context.grant_permissions(["clipboard-read","clipboard-write"],origin=url.rstrip("/"))
        def state():return page.request.get(url+"state").json()
        for name,body in cases.items():
            results=[]
            for key,mark in [("b","**"),("i","*"),("clipboard",""),("paste-redo","")]:
                src="Start\n\n"+body+"\n\n## End"
                assert page.request.post(url+"save",headers={"Origin":url.rstrip("/")},data={"baseRev":state()["headRev"],"text":src}).ok
                page.goto(url);page.locator(".cm-content").wait_for()
                if name in ("cell","header"):
                    page.locator(".notes-table :is(td,th)").filter(has_text="Crow").click()
                    page.keyboard.press("Meta+a")
                else:
                    pos=hit(page)
                    if pos is None:
                        results.append("no visible text");continue
                    page.mouse.dblclick(*pos)
                if key=="paste-redo":
                    page.evaluate("navigator.clipboard.writeText('Raven')")
                    page.keyboard.press("Meta+v")
                    page.keyboard.press("Meta+z")
                    page.keyboard.press("Meta+Shift+z")
                    page.get_by_role("button",name="Save",exact=True).click()
                    page.get_by_text("Saved",exact=True).wait_for()
                    results.append("paste+redo pass" if state()["text"]==src.replace("Crow","Raven") else "paste+redo gap")
                    continue
                if key=="clipboard":
                    page.evaluate("navigator.clipboard.writeText('sentinel')")
                    page.keyboard.press("Meta+c")
                    copied=page.evaluate("navigator.clipboard.readText()")
                    page.keyboard.type("Rook")
                    page.keyboard.press("Meta+z")
                    page.get_by_role("button",name="Save",exact=True).click()
                    page.get_by_text("Saved",exact=True).wait_for()
                    results.append("copy+replace+undo pass" if copied=="Crow" and state()["text"]==src else "clipboard/undo gap")
                    continue
                page.keyboard.press("Meta+"+key)
                selection=page.evaluate("""()=>document.activeElement.tagName==='INPUT'?document.activeElement.value.slice(document.activeElement.selectionStart,document.activeElement.selectionEnd):getSelection().toString()""")
                page.get_by_role("button",name="Save",exact=True).click()
                page.get_by_text("Saved",exact=True).wait_for()
                actual=state()["text"]
                if name in ("inline code","code block") and actual==src:result="literal"
                elif actual==src.replace("Crow",mark+"Crow"+mark) and selection=="Crow":result="pass"
                elif actual==src:result="unchanged"
                else:result="selection or source mismatch"
                results.append(result)
            print(name,*results,sep=" | ",flush=True)
            expected = ("literal" if name in ("inline code","code block") else
                        "no visible text" if name in ("image","divider") else "pass")
            tail=["no visible text"]*2 if expected=="no visible text" else ["copy+replace+undo pass","paste+redo pass"]
            assert results==[expected,expected,*tail],(name,results)
        browser.close()
    finally:
        srv.terminate();srv.wait()
