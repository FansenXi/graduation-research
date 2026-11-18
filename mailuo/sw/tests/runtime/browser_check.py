from pathlib import Path
from urllib.parse import urlparse,unquote
from playwright.sync_api import sync_playwright
root=Path(__file__).resolve().parents[2]
with sync_playwright() as p:
 browser=p.chromium.launch(headless=True,executable_path='/usr/bin/chromium',args=['--no-sandbox','--no-proxy-server'])
 page=browser.new_page(viewport={'width':1400,'height':900})
 errors=[];page.on('pageerror',lambda e:errors.append(str(e)))
 def fulfill(route):
  path=(root/unquote(urlparse(route.request.url).path.lstrip('/'))).resolve()
  if not str(path).startswith(str(root)) or not path.is_file():route.fulfill(status=404,body='Not found');return
  mime={'.js':'text/javascript','.json':'application/json','.jsonl':'text/plain','.html':'text/html','.css':'text/css'}.get(path.suffix,'application/octet-stream')
  route.fulfill(status=200,body=path.read_bytes(),content_type=mime)
 page.route('**/*',fulfill)
 page.goto('http://atlas.local/apps/workbench/index.html',wait_until='networkidle',timeout=20000)
 page.wait_for_timeout(1000)
 print('scope',page.locator('#scope').inner_text(),'errors',errors,'toast',page.locator('#toast').inner_text())
 page.screenshot(path=str(root/'tests/runtime/desktop-workbench.png'))
 page.locator('#type').click();page.locator('#typeId').fill('demo.instrument');page.locator('#typeLabel').fill('实验仪器');page.locator('#fields').fill('name | string | 名称\nmodel | string | 型号');page.locator('#saveSchema').click();page.wait_for_timeout(120)
 print('schema toast',page.locator('#toast').inner_text())
 page.locator('#add').click();page.locator('#recordType').select_option('demo.instrument');page.locator('#input-name').fill('测试望远镜');page.locator('#input-model').fill('A');page.locator('#saveRecord').click();page.wait_for_timeout(150)
 print('record toast',page.locator('#toast').inner_text(),'heading',page.locator('#panel-heading').inner_text(),'errors',errors)
 page.locator('#showDetail').click();page.wait_for_timeout(700);print('detail',page.locator('#scope').inner_text(),'errors',errors)
 page.screenshot(path=str(root/'tests/runtime/detail-workbench.png'))
 mobile=browser.new_page(viewport={'width':390,'height':844},device_scale_factor=1,is_mobile=True,has_touch=True)
 mobile.route('**/*',fulfill);mobile.goto('http://atlas.local/apps/workbench/index.html',wait_until='networkidle',timeout=20000);mobile.wait_for_timeout(800);mobile.screenshot(path=str(root/'tests/runtime/mobile-workbench.png'))
 print('mobile',mobile.locator('#scope').inner_text())
 assert not errors,errors
 browser.close()
