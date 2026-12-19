import os
import subprocess
import tempfile

from playwright.sync_api import sync_playwright

source = "Above\n\n| a | b |\n| --- | --- |\n| c | d |\n\nBelow"
labels = ["Add row", "Add column", "Delete row", "Delete column", "Align left", "Align center", "Align right", "Edit source"]


def shape(page):
    return page.locator(".notes-table table").evaluate(
        "t=>[...t.rows].map(r=>[...r.cells].map(c=>[c.textContent.trim(),c.style.textAlign]))")


original = [[["a", ""], ["b", ""]], [["c", ""], ["d", ""]]]

with tempfile.TemporaryDirectory() as folder, sync_playwright() as driver:
    server = subprocess.Popen(["bun", "server.ts"], stdout=subprocess.PIPE, text=True,
                              env=dict(os.environ, NOTES_DB=folder + "/trial.sqlite"))
    try:
        url = server.stdout.readline().strip()
        browser = driver.chromium.launch(channel="chrome")
        page = browser.new_page()
        page.add_init_script("localStorage.setItem('notes.autosave', '0')")
        page.set_viewport_size({"width": 1080, "height": 700})
        state = page.request.get(url + "state").json()
        assert page.request.post(url + "save", headers={"Origin": url.rstrip("/")},
                                 data={"baseRev": state["headRev"], "text": source}).ok
        page.goto(url)
        bar = page.get_by_role("toolbar", name="Table controls")
        cell = page.get_by_label("Edit table cell")

        def open_cell(text):
            page.locator(".notes-table td, .notes-table th").filter(has_text=text).first.click()
            cell.wait_for()

        def press(label):
            page.get_by_role("button", name=label, exact=True).click()

        def undo_from_editor():
            page.keyboard.press("Escape")
            assert cell.count() == 0 and bar.count() == 0
            page.keyboard.press("ControlOrMeta+z")

        page.locator(".notes-table table").wait_for()
        assert bar.count() == 0
        open_cell("c")
        assert [b.get_attribute("aria-label") or b.text_content() for b in bar.get_by_role("button").all()] == labels
        assert [b.get_attribute("title") for b in bar.get_by_role("button").all() if b.get_attribute("aria-label")] == labels[4:7]
        bar_box, table_box = bar.bounding_box(), page.locator(".notes-table table").bounding_box()
        assert bar_box["y"] + bar_box["height"] <= table_box["y"], (bar_box, table_box)

        press("Add row")
        assert shape(page) == original + [[["", ""], ["", ""]]]
        assert cell.count() == 1 and abs(cell.bounding_box()["y"] - page.locator(".notes-table tr").nth(2).bounding_box()["y"]) <= 2
        undo_from_editor()
        assert shape(page) == original

        open_cell("c")
        press("Add column")
        assert [[c[0] for c in r] for r in shape(page)] == [["a", "", "b"], ["c", "", "d"]]
        undo_from_editor()
        assert shape(page) == original

        open_cell("c")
        press("Delete row")
        assert shape(page) == original[:1]
        undo_from_editor()
        assert shape(page) == original

        open_cell("d")
        press("Delete column")
        assert shape(page) == [[["a", ""]], [["c", ""]]]
        undo_from_editor()
        assert shape(page) == original

        for label, align in (("Align left", "left"), ("Align center", "center"), ("Align right", "right")):
            open_cell("d")
            press(label)
            assert [[c[1] for c in r] for r in shape(page)] == [["", align], ["", align]], label
            assert cell.count() == 1
            undo_from_editor()
            assert shape(page) == original

        open_cell("a")
        press("Delete row")
        assert shape(page) == original and cell.count() == 1

        open_cell("c")
        press("Add row")
        page.keyboard.press("ControlOrMeta+z")
        assert shape(page) == original

        open_cell("c")
        press("Edit source")
        assert cell.count() == 0 and bar.count() == 0
        assert page.locator(".notes-table").count() == 0
        assert page.locator(".cm-line").filter(has_text="| c | d |").count() == 1

        page.locator(".cm-line").filter(has_text="Below").click()
        open_cell("c")
        press("Add row")
        page.keyboard.press("Escape")
        page.keyboard.press("Meta+s")
        expected = source.replace("| c | d |", "| c | d |\n|  |  |")
        for _ in range(50):
            if page.request.get(url + "state").json()["text"] == expected:
                break
            page.wait_for_timeout(100)
        actual = page.request.get(url + "state").json()["text"]
        assert actual == expected, repr(actual)
        browser.close()
    finally:
        server.terminate()
        server.wait()
print("table toolbar ok")
