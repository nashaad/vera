import os
import subprocess
import tempfile
from playwright.sync_api import sync_playwright

source = "# Launch plan\n\nLaunch Monday with a longer line of text here.\n\nAnother paragraph."
with tempfile.TemporaryDirectory() as folder, sync_playwright() as driver:
    server = subprocess.Popen(["bun", "server.ts"], stdout=subprocess.PIPE, text=True,
                              env=dict(os.environ, NOTES_DB=folder + "/trial.sqlite"))
    try:
        url = server.stdout.readline().strip()
        browser = driver.chromium.launch(channel="chrome")
        page = browser.new_page()
        page.set_default_timeout(5000)
        page.add_init_script("localStorage.setItem('notes.autosave', '0')")
        page.set_viewport_size({"width": 900, "height": 500})
        state = page.request.get(url + "state").json()
        assert page.request.post(url + "save", headers={"Origin": url.rstrip("/")},
                                 data={"baseRev": state["headRev"], "text": source}).ok
        page.goto(url)
        page.locator(".cm-line").first.wait_for()
        button = page.locator(".insert-only")
        assert page.evaluate("() => document.querySelector('.insert-only').hidden") is True
        page.mouse.move(300, 157)
        page.wait_for_function("() => !document.querySelector('.insert-only').hidden")
        page.wait_for_timeout(1400)
        assert page.evaluate("() => document.querySelector('.insert-only').hidden") is True
        page.mouse.move(301, 158)
        page.wait_for_function("() => !document.querySelector('.insert-only').hidden")
        page.locator(".cm-line").nth(2).click()
        page.wait_for_function("() => !document.querySelector('.insert-only').hidden")
        page.keyboard.press("ArrowRight")
        page.wait_for_function("() => !document.querySelector('.insert-only').hidden")
        page.wait_for_timeout(1400)
        assert page.evaluate("() => document.querySelector('.insert-only').hidden") is True
        page.keyboard.press("ArrowLeft")
        page.wait_for_function("() => !document.querySelector('.insert-only').hidden")
        page.keyboard.type("x")
        page.wait_for_function("() => document.querySelector('.insert-only').hidden")
        page.wait_for_timeout(1400)
        assert page.evaluate("() => document.querySelector('.insert-only').hidden") is True
        page.mouse.move(302, 160)
        page.wait_for_function("() => !document.querySelector('.insert-only').hidden")
        cross = page.evaluate("""() => {
            const style = getComputedStyle(document.querySelector('.insert-only'), '::before');
            return { width: style.width, height: style.height, display: style.display };
        }""")
        assert cross == {"width": "12px", "height": "1.5px", "display": "block"}, cross
        browser.close()
    finally:
        server.terminate()
        server.wait()
print("block-add show and hide: passed")
