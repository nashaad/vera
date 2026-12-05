"""Type on both sides of rendered blocks and compare every saved byte."""
import re
import os
import subprocess
import tempfile
from pathlib import Path

from playwright.sync_api import sync_playwright

blocks = {
    "table": "| Lookout | Bearing |\n| --- | --- |\n| Crow 01 | 045 |",
    "code": "```python\nprint(1)\n```",
    "callout": "> [!warning]\n> Low tide",
    "columns": "> [!col]\n>> [!col-md]\n>> Port\n>\n>> [!col-md]\n>> Starboard",
    "image": "![Route](reef-chart.png)",
    "heading": "### Watch",
    "list": "- Crow one\n- Crow two",
}

def run(page, url, name, block, side):
    lines = ["Start", "", *block.splitlines(), "", "End"]
    target = 1 if side == "before" else len(lines) - 2
    source = "\n".join(lines)
    def state():
        return page.request.get(url + "state").json()
    assert page.request.post(url + "save", headers={"Origin": url.rstrip("/")},
                             data={"baseRev": state()["headRev"], "text": source}).ok
    page.goto(url)
    empty = page.locator(".cm-line").filter(has_text=re.compile("^$"))
    anchor = empty.first if side == "before" else empty.last
    anchor.click(position={"x": 4, "y": 6})
    for char in "north":
        page.keyboard.type(char)
        if name == "table" and side == "after":
            assert page.locator(".notes-table").is_visible(), "Typing below the table exposed its source"
    page.keyboard.press("ArrowLeft")
    page.keyboard.type("X")
    page.keyboard.press("Meta+s")
    page.get_by_text("Saved", exact=True).wait_for()
    lines[target] = "nortXh"
    actual = state()["text"]
    assert actual == "\n".join(lines), (name, side, repr(actual))

with tempfile.TemporaryDirectory() as folder, sync_playwright() as driver:
    env = dict(os.environ, NOTES_DB=str(Path(folder) / "trial.sqlite"))
    server = subprocess.Popen(["bun", "server.ts"], env=env, stdout=subprocess.PIPE, text=True)
    try:
        url = server.stdout.readline().strip()
        browser = driver.chromium.launch(channel="chrome")
        for width in [460, 1080]:
            page = browser.new_page(viewport={"width": width, "height": 710})
            page.add_init_script("localStorage.setItem('notes.autosave', '0')")
            page.set_default_timeout(4000)
            for name, block in blocks.items():
                for side in ["before", "after"]:
                    run(page, url, name, block, side)
            page.close()
        browser.close()
        print("28 typing cases passed")
    finally:
        server.terminate()
        server.wait()
