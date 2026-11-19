import json, tempfile, unittest, shutil, subprocess, sys
from pathlib import Path
ROOT=Path(__file__).resolve().parents[1]
SCRIPT=ROOT/'tools/pack_editor.py'
BASE=ROOT/'domain-packs/history-of-science'
class PackEditorTest(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory();self.root=Path(self.temp.name)/'history-of-science'
        shutil.copytree(BASE,self.root)
    def tearDown(self):self.temp.cleanup()
    def command(self,*args):
        return subprocess.run([sys.executable,str(SCRIPT),*args,'--pack',str(self.root)],capture_output=True,text=True)
    def test_audit(self):
        p=self.command('audit');self.assertEqual(p.returncode,0,p.stderr)
        self.assertEqual(json.loads(p.stdout)['records'],67)
    def test_add_and_duplicate_reject(self):
        record={'id':'topic:sample','typeId':'history.knowledge_topic','schemaVersion':1,'fields':{'name':'样本','domain':'math','tier':'macro','review':'candidate'}}
        inp=Path(self.temp.name)/'record.json';inp.write_text(json.dumps(record))
        result=self.command('add-record','--topic','medieval-math','--input',str(inp))
        self.assertEqual(result.returncode,0,result.stderr)
        audit=self.command('audit');self.assertEqual(json.loads(audit.stdout)['records'],68)
        duplicate=self.command('add-record','--topic','medieval-math','--input',str(inp))
        self.assertNotEqual(duplicate.returncode,0)
    def test_invalid_data_rolls_back(self):
        record={'id':'topic:invalid','typeId':'history.knowledge_topic','schemaVersion':1,'fields':{'name':'x','unregistered':'bad'}}
        inp=Path(self.temp.name)/'invalid.json';inp.write_text(json.dumps(record))
        before=(self.root/'manifest.json').read_bytes()
        result=self.command('add-record','--topic','invalid-data','--input',str(inp))
        self.assertNotEqual(result.returncode,0)
        self.assertEqual((self.root/'manifest.json').read_bytes(),before)
        self.assertFalse((self.root/'data/records/invalid-data.jsonl').exists())
if __name__=='__main__':unittest.main()
