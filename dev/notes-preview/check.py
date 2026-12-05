import os,subprocess,tempfile
from playwright.sync_api import sync_playwright
with tempfile.TemporaryDirectory() as d:
 srv=subprocess.Popen(['bun','server.ts'],env=dict(os.environ,NOTES_DB=d+'/test.sqlite'),stdout=subprocess.PIPE,text=True)
 try:
  url=srv.stdout.readline().strip()
  with sync_playwright() as w:
   b=w.chromium.launch(channel='chrome');p=b.new_page();q=b.new_page()
   for page in [p,q]:page.add_init_script("localStorage.setItem('notes.autosave','0')");page.goto(url);page.locator('.cm-line').filter(has_text='Launch Monday').click();page.keyboard.press('End')
   p.keyboard.insert_text(' with toasts');caret=lambda:p.evaluate('()=>[getSelection().anchorNode.textContent,getSelection().anchorOffset,document.activeElement.className]');before=caret()
   for _ in 'Monday':q.keyboard.press('Backspace')
   q.keyboard.insert_text('Friday');q.keyboard.press('Meta+s');p.get_by_role('status').filter(has_text='Note changed').wait_for();assert before==caret();p.keyboard.press('Meta+s');p.get_by_text('Use Launch Friday with toasts',exact=True).click();p.reload();p.locator('.cm-line').filter(has_text='Launch Friday with toasts').wait_for();print('Two-client notice, focus, caret, conflict choice and reload passed');b.close()
 finally:srv.terminate();srv.wait()
