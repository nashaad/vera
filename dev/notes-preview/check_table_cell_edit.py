import os
import subprocess
import tempfile
from pathlib import Path

from playwright.sync_api import sync_playwright

source = "Above\n\n|  |  |\n| -- | -- |\n|  |  |\n\nBelow"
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
            state = page.request.get(url+"state").json()
            assert page.request.post(url+"save",headers={"Origin":url.rstrip("/")},data={"baseRev":state["headRev"],"text":source}).ok
            page.goto(url)
            table = page.locator(".notes-table table")
            first = table.locator("th").first
            first.wait_for()
            before = first.bounding_box()
            first.click()
            active = page.get_by_label("Edit table cell")
            assert abs(active.bounding_box()["y"] - before["y"]) <= 1
            page.keyboard.type("Watch")
            page.keyboard.press("ArrowRight")
            page.keyboard.type("Bearing")
            page.keyboard.press("ArrowDown")
            page.keyboard.type("045")
            page.keyboard.press("ArrowDown")
            assert active.count() == 0
            assert table.is_visible()
            page.keyboard.press("ArrowUp")
            assert active.count() == 1
            page.keyboard.press("Meta+s")
            page.get_by_text("Saved",exact=True).wait_for()
            actual=page.request.get(url+"state").json()["text"]
            assert actual == source.replace("|  |  |","|Watch  |Bearing  |",1).replace("|  |  |","|  |045  |"), repr(actual)
        browser.close()
    finally:
        server.terminate()
        server.wait()
