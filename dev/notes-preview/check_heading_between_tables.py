import os
from io import BytesIO
from PIL import Image, ImageColor
import subprocess
import tempfile
from pathlib import Path

from playwright.sync_api import sync_playwright

source = "| Lookout" + Path("kitchen-sink.md").read_text().rsplit("| Lookout", 1)[1]
heading = "### Formatted table cells"
with tempfile.TemporaryDirectory() as folder, sync_playwright() as driver:
    server = subprocess.Popen(["bun", "server.ts"], stdout=subprocess.PIPE, text=True,
                              env=dict(os.environ, NOTES_DB=folder + "/trial.sqlite"))
    try:
        url = server.stdout.readline().strip()
        browser = driver.chromium.launch(channel="chrome")
        page = browser.new_page()
        page.add_init_script("localStorage.setItem('notes.autosave', '0')")
        for width in (460, 1080):
            page.set_viewport_size({"width": width, "height": 700})
            for key in ("Backspace", "Alt+ArrowUp"):
                state = page.request.get(url + "state").json()
                assert page.request.post(url + "save", headers={"Origin": url.rstrip("/")},
                                         data={"baseRev":state["headRev"], "text":source}).ok
                page.goto(url)
                line = page.locator(".cm-line").filter(has_text="Formatted table cells")
                line.click()
                page.keyboard.press("Meta+ArrowLeft")
                page.keyboard.press("Shift+ArrowLeft")
                assert page.evaluate("getSelection().toString()")=="\n"
                page.evaluate("()=>new Promise(requestAnimationFrame)")
                assert page.locator("#popup button").count()==0
                bounds=line.bounding_box()
                tint=line.evaluate("el=>getComputedStyle(el).getPropertyValue('--vera-selection').trim()")
                gutter=page.screenshot(clip={"x":bounds["x"]-8,"y":bounds["y"]+2,"width":7,"height":10})
                assert ImageColor.getrgb(tint) not in set(Image.open(BytesIO(gutter)).convert("RGB").getdata()),"selection painted in gutter"
                page.keyboard.press("Meta+b")
                page.keyboard.press("Meta+i")
                page.keyboard.press("ArrowRight")
                page.keyboard.press(key)
                assert page.locator(".cm-activeLine").inner_text() == heading
                assert page.locator(".notes-table").count() == 2
                page.keyboard.type("X")
                page.keyboard.press("Meta+s")
                page.get_by_text("Saved",exact=True).wait_for()
                actual = page.request.get(url + "state").json()["text"]
                expected = source.replace("\n\n"+heading, "\nX"+heading + ("\n" if key.startswith("Alt") else ""))
                assert actual == expected,(key,actual)
        browser.close()
    finally:
        server.terminate()
        server.wait()
