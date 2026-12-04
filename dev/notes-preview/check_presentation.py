import os, subprocess, tempfile
from playwright.sync_api import sync_playwright
with tempfile.TemporaryDirectory() as folder:
    server = subprocess.Popen(["bun", "server.ts"], env=dict(os.environ, NOTES_DB=folder+"/notes.sqlite"), stdout=subprocess.PIPE,text=True)
    try:
        url = server.stdout.readline().strip()
        with sync_playwright() as w:
            browser=w.chromium.launch(channel="chrome")
            page=browser.new_page(viewport={"width":900,"height":650})
            page.set_default_timeout(5000)
            page.goto(url)
            def save(text):
                state=page.request.get(url+"state").json()
                assert page.request.post(url+"save",headers={"Origin":url.rstrip("/")},data={"baseRev":state["headRev"],"text":text}).ok
            from pathlib import Path
            import re
            sample=Path("kitchen-sink.md").read_text().split("## Callout gallery")[0]
            sample=re.sub(r"data:image/png;base64,[^)]+","reef-chart.png",sample)
            save(sample)
            page.reload()
            for reading in [False,True]:
                if reading:
                    page.get_by_role("button",name="Note menu").click()
                    page.get_by_text("Reading view",exact=True).click()
                scope="article.reading" if reading else ".cm-content"
                page.evaluate("window.scrollTo(0,document.body.scrollHeight)")
                chart=page.locator(scope+" img[alt*=reef]").last
                chart.scroll_into_view_if_needed()
                assert chart.evaluate("async el=>{await el.decode();return el.naturalWidth===390}")
                page.evaluate("window.scrollTo(0,document.body.scrollHeight*0.52)")
                code=page.locator(scope+(" pre" if reading else " .cm-line.cm-md-code-block")).first
                code.scroll_into_view_if_needed()
                assert code.evaluate("el=>getComputedStyle(el).paddingLeft")=="16px"
                cols=page.locator(scope+" .notes-column")
                cols.first.scroll_into_view_if_needed()
                a,b=[c.bounding_box() for c in cols.all()]
                assert abs(a["y"]-b["y"])<2 and b["x"]>=a["x"]+a["width"],(a,b)
                if not reading:
                    table=page.locator(".notes-table table")
                    table.scroll_into_view_if_needed()
                    h=page.get_by_text("Watch log",exact=True)
                    assert abs(h.bounding_box()["x"]-table.bounding_box()["x"])<2,(h.bounding_box(),table.bounding_box())
            page.get_by_role("button",name="Note menu").click()
            select=page.get_by_label("Theme")
            for theme in ["light","vera-purple","nightowl","dark","light"]:
                select.select_option(theme)
                assert page.locator("html").get_attribute("data-theme")==theme
            page.reload()
            assert page.locator("html").get_attribute("data-theme")=="light"
            browser.close()
    finally:
        server.terminate()
        server.wait()
