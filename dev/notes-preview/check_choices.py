import os,subprocess,tempfile
from playwright.sync_api import sync_playwright
def trial(choice, expected):
 with tempfile.TemporaryDirectory() as d:
  srv=subprocess.Popen(['bun','server.ts'],env=dict(os.environ,NOTES_DB=d+'/test.sqlite'),stdout=subprocess.PIPE,text=True)
  try:
   url=srv.stdout.readline().strip()
   with sync_playwright() as w:
    b=w.chromium.launch(channel='chrome');p=b.new_page();q=b.new_page()
    p.on("pageerror",lambda e:print(str(e)[:450],flush=True));p.set_default_timeout(3000)
    for page in [p,q]:page.add_init_script("localStorage.setItem('notes.autosave','0')");page.goto(url);page.locator('.cm-line').filter(has_text='Launch Monday').click();page.keyboard.press('End')
    p.keyboard.insert_text(' with toasts');caret=lambda:p.evaluate('()=>[getSelection().anchorNode.textContent,getSelection().anchorOffset,document.activeElement.className]');before=caret()
    for _ in 'Monday':q.keyboard.press('Backspace')
    q.keyboard.insert_text('Friday');q.keyboard.press('Meta+s');p.get_by_role('status').filter(has_text='Note changed').wait_for();assert before==caret();p.get_by_text('View change',exact=True).click()
    diff=p.get_by_label('Changes since you opened this revision')
    assert diff.locator('.previous code').inner_text()=='Launch Monday' and diff.locator('.incoming code').inner_text()=='Launch Friday'
    p.keyboard.press('Escape')
    assert not p.locator('dialog').count()
    p.keyboard.press('Meta+s')
    p.get_by_role('button',name=choice,exact=True).click()
    p.get_by_role('status').filter(has_text='Saved').wait_for()
    p.reload()
    assert p.request.get(url+'state').json()['text']=='# Launch plan\n\n'+expected+'\n\n'
    print(choice,expected)
    b.close()
  finally:srv.terminate();srv.wait()

for choice,expected in [('Use Launch Friday with toasts','Launch Friday with toasts'),('Keep saved','Launch Friday'),('Use my edit','Launch Monday with toasts')]:
 trial(choice,expected)
