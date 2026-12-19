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
            page.add_init_script("localStorage.setItem('notes.autosave','0')")
            page.goto(url)
            def save(text):
                state=page.request.get(url+"state").json()
                assert page.request.post(url+"save",headers={"Origin":url.rstrip("/")},data={"baseRev":state["headRev"],"text":text}).ok
            save("Toast 1\nCount 4")
            page.reload()
            save("Toast 2\nCount 5")
            page.get_by_text("View change",exact=True).click()
            cards=page.locator("dialog .change-card")
            cards.first.get_by_role("button",name="Apply to draft").click()
            cards.first.get_by_text("Applied to draft",exact=True).wait_for()
            assert cards.first.locator(".applied-shine").evaluate("el=>getComputedStyle(el).animationName")== "applied-sweep"
            assert cards.last.locator(".applied-shine").count()==0
            assert cards.last.get_by_role("button",name="Apply to draft").is_visible()
            lines=page.locator(".cm-line").all_text_contents()
            assert "Toast 2" in lines and "Count 4" in lines,lines
            cards.last.get_by_role("button",name="Apply to draft").click()
            cards.last.locator(".applied-shine").wait_for()
            page.wait_for_selector("dialog",state="hidden")
            assert "Count 5" in page.locator(".cm-line").all_text_contents()
            original="Launch Friday with toast 1\nCount 4\n\nLocal paragraph"
            save(original)
            page.reload()
            page.get_by_text("Local paragraph",exact=True).click()
            page.keyboard.press("End")
            page.keyboard.insert_text(" draft")
            save(original.replace("1","2").replace("4","5"))
            page.get_by_text("View change",exact=True).click()
            assert page.locator(".change-card").count()==2
            page.get_by_role("button",name="Close",exact=True).click()
            page.get_by_role("button",name="Note menu").click()
            page.get_by_text("Show gutter changes",exact=True).click()
            markers=page.get_by_role("button",name="Review change here")
            assert markers.count()==2
            assert page.locator(".cm-content .saved-marker").count()==0
            assert page.locator(".cm-saved-changes .saved-marker").count()==2
            assert markers.first.bounding_box()["x"] < page.locator(".cm-content").bounding_box()["x"]
            markers.first.click()
            page.get_by_role("button",name="Apply to draft",exact=True).click()
            markers.first.wait_for()
            assert markers.count()==1
            page.wait_for_selector("dialog",state="hidden")
            assert page.locator(".cm-line").evaluate_all("""lines => lines.some(line => {const el=line.cloneNode(true);el.querySelectorAll('.saved-marker').forEach(node=>node.remove());return el.textContent==='Count 4'})""")
            page.keyboard.insert_text(" continued")
            page.keyboard.press("Meta+s")
            page.get_by_role("status").filter(has_text="Saved").wait_for()
            assert page.request.get(url+"state").json()["text"]==original.replace("1","2").replace("4","5")+" draft continued"
            save(page.request.get(url+"state").json()["text"].replace("toast 2","toast 8"))
            single=page.get_by_role("button",name="Review change here")
            single.click()
            page.get_by_role("button",name="Apply to draft").click()
            page.get_by_role("status").filter(has_text="Saved").wait_for()
            assert single.count()==0
            assert page.get_by_text("View change",exact=True).count()==0
            before=page.request.get(url+"state").json()["text"]
            page.locator(".cm-line").filter(has_text="toast 8").click()
            page.keyboard.press("End")
            page.keyboard.press("Backspace")
            page.keyboard.insert_text("9")
            save(before.replace("toast 8","toast 6"))
            page.get_by_text("View change",exact=True).click()
            save(before.replace("toast 8","toast 9"))
            page.wait_for_selector("dialog",state="hidden")
            assert "toast 9" in page.locator(".cm-content").inner_text()
            plus=page.get_by_role("button",name="Insert block")
            before=page.locator(".cm-content").inner_text()
            assert plus.evaluate("el=>Number(getComputedStyle(el).opacity)>0")
            plus.hover()
            plus.click()
            page.get_by_text("Heading 1",exact=True).wait_for()
            assert plus.bounding_box()["x"] < page.locator(".cm-content").bounding_box()["x"]
            assert page.locator(".cm-content").inner_text()==before
            page.keyboard.press("Escape")
            assert page.locator(".cm-content").inner_text()==before
            plus.click()
            page.get_by_text("Heading 1",exact=True).click()
            assert "/" not in page.locator(".cm-content").inner_text()
            page.keyboard.press("End")
            page.keyboard.press("Enter")
            page.keyboard.insert_text("/")
            page.get_by_text("Heading 1",exact=True).wait_for()
            page.keyboard.press("Escape")
            save("Something else entirely 101\n\nMove me")
            page.reload()
            page.get_by_text("Something else entirely 101",exact=True).click()
            add=page.get_by_role("button",name="Insert block")
            page.wait_for_timeout(350)
            previous=add.bounding_box()
            page.get_by_text("Move me",exact=True).hover()
            page.wait_for_timeout(350)
            current=add.bounding_box()
            assert current["y"]>previous["y"] and current["x"]==previous["x"]

            page.get_by_role("button",name="Insert block").click()
            page.get_by_role("menuitem",name="Columns",exact=True).click()
            page.keyboard.press("Control+Home")
            page.locator(".cm-line").filter(has_text="Something else entirely").click()
            assert page.locator(".cm-content .notes-column").count()==2
            browser.close()
    finally:
        server.terminate()
        server.wait()
