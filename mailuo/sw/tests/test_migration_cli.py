import hashlib,importlib.util,json,os,pathlib,subprocess,sys,tempfile,unittest
from unittest import mock

ROOT=pathlib.Path(__file__).resolve().parents[1]
SRC=ROOT/'tests/fixtures/v04_atlas_data.json'


class MigrationCLITest(unittest.TestCase):
 @classmethod
 def setUpClass(cls):
  cls.source_bytes=SRC.read_bytes()
  cls.source=json.loads(cls.source_bytes)
  cls.source_sha=hashlib.sha256(cls.source_bytes).hexdigest()
  cls.script=ROOT/'tools/migrate_v04.py'
  cls.temp=tempfile.TemporaryDirectory(prefix='mailuo-v04-test-')
  cls.root=pathlib.Path(cls.temp.name)
  cls.output=cls.root/'migrated'
  result=cls.run_cli('--source',str(SRC),'--output',str(cls.output))
  if result.returncode:
   raise AssertionError(f'migration failed: {result.stderr}')
  cls.report=json.loads(result.stdout)
  cls.manifest=json.loads((cls.output/'manifest.json').read_text(encoding='utf-8'))

 @classmethod
 def tearDownClass(cls):
  cls.temp.cleanup()

 @classmethod
 def run_cli(cls,*args):
  env={**os.environ,'PYTHONIOENCODING':'utf-8'}
  return subprocess.run([sys.executable,str(cls.script),*args],cwd=ROOT,env=env,
                        capture_output=True,text=True,encoding='utf-8')

 @classmethod
 def rows(cls,kind):
  return [json.loads(line) for f in cls.manifest['files'] if f['kind']==kind
          for line in (cls.output/f['path']).read_text(encoding='utf-8').splitlines() if line]

 def test_source_bytes_hash_and_provenance_are_preserved(self):
  self.assertEqual(SRC.read_bytes(),self.source_bytes)
  self.assertEqual(self.report['sourceSha256'],self.source_sha)
  self.assertEqual(self.report['sourceVersion'],self.source['version'])
  self.assertEqual(self.report['sourceProvenance'],'repository-fixture')
  self.assertFalse(self.report['productionOriginVerified'])
  self.assertIn('not been independently verified',self.report['provenanceNotice'])
  raw=self.output/self.report['attachments']['originalSource']
  self.assertEqual(raw.read_bytes(),self.source_bytes)
  self.assertEqual(json.loads(raw.read_bytes()),self.source)
  self.assertEqual(json.loads((self.output/'migration-report.json').read_text(encoding='utf-8')),self.report)
  self.assertIn('not declared',self.report['notes'][-1])
  self.assertEqual(self.manifest['formatVersion'],'0.5.0')
  self.assertNotIn('attachments',self.manifest)

 def test_id_map_and_every_original_entity(self):
  records={item['id']:item for item in self.rows('record')}
  relations={item['id']:item for item in self.rows('relation')}
  sources={item['id']:item for item in self.rows('source')}
  index=json.loads((self.output/'meta/record-index.json').read_text(encoding='utf-8'))
  view=json.loads((self.output/self.manifest['views'][0]).read_text(encoding='utf-8'))
  mapping_path=self.output/self.report['attachments']['idMap']
  self.assertEqual(hashlib.sha256(mapping_path.read_bytes()).hexdigest(),self.report['attachments']['idMapSha256'])
  mapping=json.loads(mapping_path.read_text(encoding='utf-8'))
  self.assertEqual(mapping['sourceSha256'],self.source_sha)
  self.assertEqual((len(records),len(relations),len(sources)),(67,94,7))
  for key,original,actual in [('records',self.source['nodes'],records),('relations',self.source['edges'],relations),('sources',self.source['sources'],sources)]:
   self.assertEqual(len(mapping[key]),len(original))
   for i,item in enumerate(original):
    entry=mapping[key][i]
    self.assertEqual((entry['sourceId'],entry['targetId'],entry['sourceIndex']),(item['id'],item['id'],i))
    self.assertIn(item['id'],actual)
    target_rows=[json.loads(line) for line in (self.output/entry['targetFile']).read_text(encoding='utf-8').splitlines() if line]
    self.assertTrue(any(row['id']==item['id'] for row in target_rows))
    if key=='sources':
     self.assertEqual(actual[item['id']],item)
     self.assertEqual(actual[item['id']]['evidence_level'],item['evidence_level'])
    else:
     self.assertEqual(actual[item['id']]['legacy'],item)
  for node in self.source['nodes']:
   target=records[node['id']]
   fields={'name':node.get('label',''),**{k:v for k,v in node.items() if k not in ('id','label','type','x','y')}}
   self.assertEqual(target['fields'],fields)
   self.assertEqual(target['typeId'],'history.'+node['type'])
   self.assertEqual(view['positions'][node['id']],{'x':node['x'],'y':node['y']})
   self.assertEqual(index[node['id']],{'file':next(e['targetFile'] for e in mapping['records'] if e['sourceId']==node['id']),'typeId':target['typeId']})
  for edge in self.source['edges']:
   target=relations[edge['id']]
   self.assertEqual(target['roles'],{'source':[edge['from']],'target':[edge['to']]})
   self.assertEqual(target['fields'],{k:v for k,v in edge.items() if k not in ('id','from','to','relation')})
   self.assertEqual(target['fields']['status'],edge['status'])
   for source_id in edge.get('source_ids',[]):
    self.assertIn(source_id,sources)

 def test_manifest_counts_and_all_checksums(self):
  for descriptor in self.manifest['files']:
   payload=(self.output/descriptor['path']).read_bytes()
   self.assertEqual(hashlib.sha256(payload).hexdigest(),descriptor['sha256'])
   self.assertEqual(len(payload.splitlines()),descriptor['count'])

 def test_existing_destinations_and_overwrite_are_never_changed(self):
  before={str(path.relative_to(self.output)):hashlib.sha256(path.read_bytes()).hexdigest()
          for path in self.output.rglob('*') if path.is_file()}
  self.assertNotEqual(self.run_cli('--source',str(SRC),'--output',str(self.output)).returncode,0)
  after={str(path.relative_to(self.output)):hashlib.sha256(path.read_bytes()).hexdigest()
         for path in self.output.rglob('*') if path.is_file()}
  self.assertEqual(after,before)
  with tempfile.TemporaryDirectory(dir=self.root,prefix='existing-') as root:
   root=pathlib.Path(root)
   empty=root/'empty';empty.mkdir()
   populated=root/'populated';populated.mkdir();(populated/'sentinel').write_bytes(b'preserve')
   file=root/'file';file.write_bytes(b'preserve-file')
   for target in (empty,populated,file):
    for option in ([],['--overwrite']):
     result=self.run_cli('--source',str(SRC),'--output',str(target),*option)
     self.assertNotEqual(result.returncode,0)
   self.assertEqual(list(empty.iterdir()),[])
   self.assertEqual((populated/'sentinel').read_bytes(),b'preserve')
   self.assertEqual(file.read_bytes(),b'preserve-file')
   new=root/'overwrite-new'
   self.assertNotEqual(self.run_cli('--source',str(SRC),'--output',str(new),'--overwrite').returncode,0)
   self.assertFalse(new.exists())
   self.assertNotEqual(self.run_cli('--source',str(SRC),'--output',str(SRC)).returncode,0)
   self.assertEqual(SRC.read_bytes(),self.source_bytes)

 def test_invalid_input_leaves_no_output_or_parent(self):
  def duplicate_source(source):source['sources'].append(dict(source['sources'][0]))
  def missing_source(source):source['edges'][0]['source_ids']=['missing:source']
  def missing_node_source(source):source['nodes'][0]['source_ids']=['missing:source']
  def missing_endpoint(source):source['edges'][0]['to']='missing:node'
  def traversal_tier(source):source['nodes'][0]['tier']='../../outside'
  def traversal_domain(source):source['nodes'][0]['domain']='..\\outside'
  def drive_domain(source):source['nodes'][0]['domain']='C:outside'
  def reserved_segment(source):source['nodes'][0]['tier']='CON'
  def source_list_not_array(source):source['edges'][0]['source_ids']='rs-a5'
  def unsupported_version(source):source['version']='0.5.0'
  def duplicate_node(source):source['nodes'].append(dict(source['nodes'][0]))
  def duplicate_edge(source):source['edges'].append(dict(source['edges'][0]))
  def collision(source):
   source['nodes'][0].update(tier='a-b',domain='c')
   source['nodes'][1].update(tier='a',domain='b-c')
  scenarios=[(duplicate_source,'duplicate source ID'),(missing_source,'dangling source_id'),(missing_node_source,'dangling source_id'),
             (missing_endpoint,'dangling to'),(traversal_tier,'unsafe'),(traversal_domain,'unsafe'),
             (drive_domain,'unsafe'),(reserved_segment,'unsafe'),(source_list_not_array,'source_ids must be an array'),
             (unsupported_version,'unsupported source version'),(duplicate_node,'duplicate node ID'),
             (duplicate_edge,'duplicate edge ID'),(collision,'shard path collision')]
  with tempfile.TemporaryDirectory(dir=self.root,prefix='invalid-') as root:
   root=pathlib.Path(root)
   for index,(mutate,message) in enumerate(scenarios):
    with self.subTest(case=message,index=index):
     data=json.loads(self.source_bytes);mutate(data)
     source=root/f'input-{index}.json';source.write_text(json.dumps(data,ensure_ascii=False),encoding='utf-8')
     before=source.read_bytes();parent=root/f'not-created-{index}';target=parent/'out'
     result=self.run_cli('--source',str(source),'--output',str(target))
     self.assertNotEqual(result.returncode,0)
     self.assertIn(message,result.stderr)
     self.assertEqual(source.read_bytes(),before)
     self.assertFalse(target.exists())
     self.assertFalse(parent.exists())
   duplicate=root/'duplicate.json'
   duplicate.write_bytes(self.source_bytes.replace(b'"version": "0.4.0"',b'"version": "0.4.0", "version": "0.4.0"',1))
   result=self.run_cli('--source',str(duplicate),'--output',str(root/'duplicate-out'))
   self.assertIn('duplicate JSON key',result.stderr)
   self.assertFalse((root/'duplicate-out').exists())
   optimized=root/'optimized.json';data=json.loads(self.source_bytes);duplicate_source(data)
   optimized.write_text(json.dumps(data,ensure_ascii=False),encoding='utf-8')
   env={**os.environ,'PYTHONIOENCODING':'utf-8','PYTHONOPTIMIZE':'1'}
   result=subprocess.run([sys.executable,str(self.script),'--source',str(optimized),'--output',str(root/'optimized-out')],
                         cwd=ROOT,env=env,capture_output=True,text=True,encoding='utf-8')
   self.assertIn('duplicate source ID',result.stderr)
   self.assertFalse((root/'optimized-out').exists())

 def test_new_nested_parent_is_supported(self):
  with tempfile.TemporaryDirectory(dir=self.root,prefix='nested-') as root:
   output=pathlib.Path(root)/'new-parent'/'pack'
   self.assertEqual(self.run_cli('--source',str(SRC),'--output',str(output)).returncode,0)
   self.assertTrue((output/'manifest.json').is_file())

 def test_failed_write_rolls_back_only_created_entries(self):
  spec=importlib.util.spec_from_file_location('v04_migrator_under_test',self.script)
  module=importlib.util.module_from_spec(spec);spec.loader.exec_module(module)
  with tempfile.TemporaryDirectory(dir=self.root,prefix='rollback-') as root:
   root=pathlib.Path(root);marker=root/'keep';marker.write_bytes(b'keep')
   target=root/'new-parent'/'pack';original=module.write_new_file;calls=[]
   def fail_second(path,payload,created):
    calls.append(path)
    if len(calls)==2:raise OSError('simulated write failure')
    original(path,payload,created)
   with mock.patch.object(module,'write_new_file',side_effect=fail_second):
    with self.assertRaisesRegex(OSError,'simulated write failure'):
     module.publish_new_directory(target,{'data/one':b'one','data/two':b'two'})
   self.assertFalse(target.exists())
   self.assertFalse(target.parent.exists())
   self.assertEqual(marker.read_bytes(),b'keep')

if __name__=='__main__':unittest.main()
