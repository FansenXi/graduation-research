import os, subprocess, pathlib, json, sys
root=pathlib.Path.cwd(); evidence=root/'evidence'/'independent-participants'; node=os.environ.get('QA_NODE','node')
env=os.environ.copy(); env.update(MAILUO_BASE_URL='http://127.0.0.1:5192/',MAILUO_PLAYWRIGHT_MODULE='C:/Users/UID06604/AppData/Local/Temp/mailuo-browser/node_modules/playwright-core')
tests=['evidence/independent-participants/independent-browser.cjs','tests/browser/relation-participants-v3.cjs','tests/browser/relation-reference-v3.cjs','tests/browser/layer-content-history-v3.cjs','tests/browser/node-delete-history-v3.cjs','tests/browser/project-saved-recovery.cjs','tests/runtime/relation-participant-edit.test.mjs','tests/runtime/relation-reconnect.test.mjs']
for test in tests:
 name=pathlib.Path(test).stem; d=evidence/name; d.mkdir(exist_ok=False); env['MAILUO_BROWSER_EVIDENCE']=str(d)
 print('RUN',test,flush=True)
 try:
  result=subprocess.run([node,test],env=env,stdout=subprocess.PIPE,stderr=subprocess.STDOUT,timeout=180)
  (d/'result.log').write_bytes(result.stdout); code=result.returncode
 except subprocess.TimeoutExpired as e:
  (d/'result.log').write_bytes((e.stdout or b'')+b'\nTIMEOUT\n'); code='TIMEOUT'
 (d/'exit.txt').write_text(str(code),encoding='utf-8'); print('DONE',name,code,flush=True)
