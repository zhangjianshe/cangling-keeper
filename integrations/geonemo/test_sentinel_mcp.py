"""Offline boundary, cache and protocol checks; no external data/services."""
import base64
import hashlib
import importlib.util
import io
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

spec=importlib.util.spec_from_file_location('bridge',Path(__file__).with_name('sentinel_mcp.py'))
m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)

class Checks(unittest.TestCase):
 def setUp(self):
  self.temp=tempfile.TemporaryDirectory();self.root=Path(self.temp.name)
  self.bridge=m.Bridge(self.root,self.root,'http://127.0.0.1:8101')
 def tearDown(self):
  for worker in self.bridge._workers:
   worker.wait(timeout=5)
  self.temp.cleanup()
 def test_paths_and_endpoint(self):
  for relative in ('../escape','/absolute','a/../../escape'):
   with self.assertRaises(ValueError):m.safe_path(self.root,relative)
  (self.root/'link').symlink_to(self.root/'tmp',target_is_directory=True)
  with self.assertRaises(ValueError):m.safe_path(self.root,'link/file')
  with self.assertRaises(ValueError):m.Bridge(self.root,self.root,'https://external.example')
 def test_bounded_arguments(self):
  for args in ({'tile':'50SKA','start':'2026-01-01','end':'2026-12-01'},{'tile':'99SKA','start':'2026-08-01','end':'2026-08-31'},{'tile':'50SKA','start':'2026-08-01','end':'2026-08-31','destination':'../x'}):
   with self.assertRaises(ValueError):self.bridge.validate('search',args)
  self.bridge.validate('search',{'tile':'50SKA','start':'2026-08-01','end':'2026-08-31'})
 def test_tampered_size_only_cache_gets_redownloaded_and_verified(self):
  ident='a'*32;body=b'correct';scene='S2B_TEST.SAFE'
  plan={'selected':{'scene':scene},'provider':'gcp-public-data-sentinel-2','completeness':'analysis-band-subset-not-complete-SAFE','bytes':7,'files':[{'path':'band.jp2','url':'https://storage.googleapis.com/bucket/file','size':len(body),'md5':base64.b64encode(hashlib.md5(body).digest()).decode(),'generation':'123'}]}
  m.atomic(self.bridge.job_path(ident),{'id':ident,'operation':'search','status':'succeeded','result':plan})
  dest=self.bridge.data/scene;dest.mkdir();(dest/'band.jp2').write_bytes(b'wrong!!')
  with patch.object(m.urllib.request,'urlopen',return_value=io.BytesIO(body)) as fetch:
   result=self.bridge.download({'plan_id':ident})
   self.assertEqual(fetch.call_args.args[0],'https://storage.googleapis.com/bucket/file?generation=123')
   self.assertEqual(result['downloaded_bytes'],len(body))
  with patch.object(m.urllib.request,'urlopen',side_effect=AssertionError('cache should be reused')):
   self.assertEqual(self.bridge.download({'plan_id':ident})['downloaded_bytes'],0)
  receipt=json.loads((dest/'keeper-acquisition.json').read_text())
  self.assertEqual(receipt['files'][0]['sha256'],hashlib.sha256(body).hexdigest())
 def test_bad_transfer_never_publishes(self):
  ident='b'*32;plan={'selected':{'scene':'S2B_BAD.SAFE'},'provider':'gcp','completeness':'subset','bytes':3,'files':[{'path':'band.jp2','url':'https://storage.googleapis.com/bucket/file','size':3,'md5':base64.b64encode(hashlib.md5(b'abc').digest()).decode(),'generation':'1'}]}
  m.atomic(self.bridge.job_path(ident),{'id':ident,'operation':'search','status':'succeeded','result':plan})
  with patch.object(m.urllib.request,'urlopen',side_effect=lambda *a,**k:io.BytesIO(b'bad')),patch.object(m.time,'sleep'):
   with self.assertRaises(ValueError):self.bridge.download({'plan_id':ident})
  self.assertFalse((self.bridge.data/'S2B_BAD.SAFE/band.jp2').exists())
  self.assertFalse(list(self.bridge.jobs.glob('*.part')))
 def test_duplicate_start_reuses_running_worker(self):
  args={'tile':'50SKA','start':'2026-08-31','end':'2026-08-31'}
  with patch.object(m.subprocess,'Popen') as spawn:
   first=self.bridge.start('search',args)
   second=self.bridge.start('search',args)
  self.assertEqual(first['job_id'],second['job_id'])
  self.assertTrue(second['reused'])
  self.assertEqual(spawn.call_count,1)
 def test_cancel_checks_worker_identity(self):
  ident='c'*32
  m.atomic(self.bridge.job_path(ident),{'id':ident,'operation':'search','status':'running','created':m.time.time(),'pid':m.os.getpid()})
  with patch.object(m.os,'kill',side_effect=AssertionError('must not signal caller')):
   with self.assertRaises(ValueError):self.bridge.cancel(ident)
 def test_durable_worker_can_be_cancelled_while_running_or_queued(self):
  fake=self.root/'packs/sentinel/examples/similar-chips/fetch-scenes.py'
  fake.parent.mkdir(parents=True)
  fake.write_text('def scenes(*args):\n import time\n time.sleep(60)\n return []\n')
  args={'tile':'50SKA','start':'2026-08-31','end':'2026-08-31'}
  first=self.bridge.start('search',args)['job_id']
  second=self.bridge.start('search',{**args,'start':'2026-08-30'})['job_id']
  try:
   for _ in range(300):
    if all(self.bridge.status(i).get('pid') for i in (first,second)):break
    m.time.sleep(.01)
   self.assertEqual(self.bridge.cancel(second)['status'],'cancelling')
   self.assertEqual(self.bridge.cancel(first)['status'],'cancelling')
   for _ in range(300):
    if all(self.bridge.status(i)['status']=='cancelled' for i in (first,second)):break
    m.time.sleep(.01)
   self.assertEqual(self.bridge.status(first)['status'],'cancelled')
   self.assertEqual(self.bridge.status(second)['status'],'cancelled')
  finally:
   for ident in (first,second):
    if self.bridge.status(ident)['status'] in ('queued','running'):
     self.bridge.cancel(ident)
 def test_mcp_discovery_and_error(self):
  messages=[{'jsonrpc':'2.0','id':1,'method':'initialize'},{'jsonrpc':'2.0','method':'notifications/initialized'},{'jsonrpc':'2.0','id':2,'method':'tools/list'},{'jsonrpc':'2.0','id':3,'method':'tools/call','params':{'name':'sentinel_job_status','arguments':{'job_id':'../escape'}}}]
  out=io.StringIO()
  with patch.object(m.sys,'stdin',io.StringIO('\n'.join(json.dumps(i) for i in messages))),patch.object(m.sys,'stdout',out):m.serve(self.bridge)
  results=[json.loads(i) for i in out.getvalue().splitlines()]
  self.assertEqual(len(results),3)
  self.assertEqual(len(results[1]['result']['tools']),5)
  self.assertTrue(results[2]['result']['isError'])
if __name__=='__main__':unittest.main()
