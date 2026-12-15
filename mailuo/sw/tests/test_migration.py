import hashlib,json,pathlib,unittest
ROOT=pathlib.Path(__file__).resolve().parents[1]
PACK=ROOT/'domain-packs/history-of-science'
SRC=ROOT/'tests/fixtures/v04_atlas_data.json'
class PackTest(unittest.TestCase):
 @classmethod
 def setUpClass(cls):
  cls.source=json.loads(SRC.read_text(encoding='utf-8'));cls.manifest=json.loads((PACK/'manifest.json').read_text(encoding='utf-8'));cls.index=json.loads((PACK/'meta/record-index.json').read_text(encoding='utf-8'))
 def rows(self,kind):
  return [json.loads(line) for f in self.manifest['files'] if f['kind']==kind for line in (PACK/f['path']).read_text(encoding='utf-8').splitlines() if line]
 def test_counts(self):
  self.assertEqual((len(self.rows('record')),len(self.rows('relation')),len(self.rows('source'))),(67,94,7))
 def test_old_values_roundtrip(self):
  self.assertEqual({r['id']:r['legacy'] for r in self.rows('record')},{n['id']:n for n in self.source['nodes']})
  self.assertEqual({r['id']:r['legacy'] for r in self.rows('relation')},{r['id']:r for r in self.source['edges']})
 def test_relation_schema_is_canonical(self):
  schema=json.loads((PACK/'schemas/history-types.json').read_text(encoding='utf-8'))
  for item in schema['relationTypes']:
   self.assertEqual(item['roles'],{'source':{'min':1,'max':1},'target':{'min':1,'max':1}})
   self.assertEqual({f['id']:f['dataType'] for f in item['fields']},{'description':'text','layer':'string','source_ids':'source-reference-list','status':'string'})
 def test_relation_sources_resolve(self):
  sources={r['id'] for r in self.rows('source')}
  for rel in self.rows('relation'):
   with self.subTest(relation=rel['id']):
    refs=rel['fields']['source_ids']
    self.assertIsInstance(refs,list)
    for ref in refs:
     self.assertIn(ref,sources)
 def test_integrity(self):
  ids={r['id'] for r in self.rows('record')}
  self.assertEqual(ids,set(self.index))
  for rel in self.rows('relation'):
   self.assertTrue(set(rel['roles']['source']+rel['roles']['target']).issubset(ids))
 def test_checksums(self):
  for f in self.manifest['files']:
   self.assertEqual(hashlib.sha256((PACK/f['path']).read_bytes()).hexdigest(),f['sha256'])
 def test_source_evidence_not_upgraded(self):
  self.assertEqual({r['fields'].get('status') for r in self.rows('relation')},{'candidate','catalogued','interpretive'})
 def test_separate_view_coordinates(self):
  for r in self.rows('record'):
   self.assertNotIn('x',r['fields']); self.assertNotIn('y',r['fields'])
  views=json.loads((PACK/'views/atlas-overview.json').read_text(encoding='utf-8'));self.assertEqual(len(views['positions']),67)
if __name__=='__main__':unittest.main()
