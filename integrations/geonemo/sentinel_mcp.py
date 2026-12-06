#!/usr/bin/env python3
"""Project-scoped, host-local Sentinel public acquisition bridge for Keeper.

Uses GeoNeMo's reviewed public Sentinel example for discovery and GeoNeMo's
versioned client API for ingestion. No database access or remote administration.
Large operations are durable jobs: MCP calls return immediately, status is polled.
"""
from __future__ import annotations

import argparse
import base64
import datetime as dt
import fcntl
import hashlib
import importlib.util
import json
import os
from pathlib import Path, PurePosixPath
import re
import signal
import shutil
import subprocess
import sys
import time
import urllib.parse
import urllib.request
import uuid
import xml.etree.ElementTree as ET

MAX_BYTES = 2 * 1024**3


def atomic(path, value):
    temporary = path.with_suffix('.new')
    temporary.write_text(json.dumps(value, ensure_ascii=False, indent=2))
    temporary.replace(path)


def safe_path(root, relative):
    parts = PurePosixPath(relative)
    if parts.is_absolute() or not parts.parts or any(p in ('.', '..') for p in parts.parts):
        raise ValueError('Unsafe relative path')
    path = root.joinpath(*parts.parts)
    for p in (path, *path.parents):
        if p.is_symlink():
            raise ValueError('Symlink paths are not supported')
        if p == root:
            break
    return path


def digest(path, algorithm='sha256'):
    with path.open('rb') as stream:
        return hashlib.file_digest(stream, algorithm).digest()


def xml_value(xml, name):
    return next(e.text for e in ET.fromstring(xml).iter() if e.tag.split('}')[-1] == name)


class Bridge:
    def __init__(self, project, geonemo, api):
        self.root = Path(project).absolute()
        if not self.root.is_dir() or any(p.is_symlink() for p in (self.root, *self.root.parents)):
            raise ValueError('Project must be an existing directory without symlinks')
        self.geonemo = Path(geonemo).resolve(strict=True)
        # Host configuration only; model tools cannot select endpoints or filesystem roots.
        url = urllib.parse.urlsplit(api)
        if url.scheme != 'http' or url.hostname not in ('127.0.0.1', 'localhost') or url.username or url.password or url.query or url.fragment or url.path not in ('', '/'):
            raise ValueError('GeoNeMo API must be a local, credential-free HTTP origin')
        self.api = api.rstrip('/')
        self._workers = []
        self.jobs = safe_path(self.root, 'tmp/geonemo-sentinel')
        self.jobs.mkdir(parents=True, exist_ok=True)
        self.data = safe_path(self.root, 'resources/sentinel')
        self.data.mkdir(parents=True, exist_ok=True)

    def example(self):
        path = self.geonemo / 'packs/sentinel/examples/similar-chips/fetch-scenes.py'
        spec = importlib.util.spec_from_file_location('geonemo_public_sentinel', path)
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        return module

    def job_path(self, ident):
        if not isinstance(ident, str) or not re.fullmatch(r'[0-9a-f]{32}', ident):
            raise ValueError('Invalid job/plan ID')
        return self.jobs / f'{ident}.json'

    def status(self, ident):
        job = json.loads(self.job_path(ident).read_text())
        if job['status'] in ('queued', 'running') and time.time() - job['created'] > 1800:
            job = {**job, 'status': 'failed', 'error': 'Job exceeded 1800 seconds; inspect project tmp log before retrying'}
        return job

    def start(self, operation, arguments):
        self.validate(operation, arguments)
        # Atomic host-local serialization prevents repeated model calls starting duplicate jobs.
        with (self.jobs / 'start.lock').open('a') as lock:
            fcntl.flock(lock, fcntl.LOCK_EX)
            for path in self.jobs.glob('*.json'):
                existing = json.loads(path.read_text())
                if existing['operation'] == operation and existing['arguments'] == arguments and self.status(existing['id'])['status'] in ('queued', 'running'):
                    return {'job_id': existing['id'], 'status': existing['status'], 'reused': True}
            ident = uuid.uuid4().hex
            atomic(self.job_path(ident), {'id': ident, 'operation': operation, 'arguments': arguments, 'created': time.time(), 'status': 'queued'})
            with (self.jobs / f'{ident}.log').open('ab') as log:
                child = subprocess.Popen([sys.executable, str(Path(__file__).resolve()), '--project-root', str(self.root), '--geonemo-root', str(self.geonemo), '--api', self.api, '--worker', ident], stdin=subprocess.DEVNULL, stdout=log, stderr=log, start_new_session=True, close_fds=True)
                self._workers = [p for p in self._workers if p.poll() is None]
                self._workers.append(child)
            return {'job_id': ident, 'status': 'queued', 'next': 'Poll sentinel_job_status; do not start the same operation again'}

    def validate(self, operation, args):
        if operation == 'search':
            if set(args) - {'tile', 'start', 'end', 'max_cloud'}:
                raise ValueError('Unknown search argument')
            if not re.fullmatch(r'\d{2}[C-HJ-NP-X][A-HJ-NP-Z]{2}', args.get('tile', '')) or not 1 <= int(args['tile'][:2]) <= 60:
                raise ValueError('Supply a Sentinel MGRS tile, e.g. 50SKA')
            start, end = dt.date.fromisoformat(args['start']), dt.date.fromisoformat(args['end'])
            if not 0 <= (end-start).days <= 31:
                raise ValueError('Date interval must be 1-32 days')
            cloud = args.get('max_cloud', 20)
            if isinstance(cloud, bool) or not isinstance(cloud, (float, int)) or not 0 <= cloud <= 100:
                raise ValueError('Cloud percentage must be 0-100')
        elif operation in ('download', 'ingest'):
            allowed = {'plan_id'} | ({'collection'} if operation == 'ingest' else set())
            if set(args) - allowed:
                raise ValueError('Unknown operation argument')
            self.plan(args['plan_id'])
            if operation == 'ingest' and not re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9._-]{0,127}', args.get('collection', '')):
                raise ValueError('Invalid collection name')
        else:
            raise ValueError('Unsupported operation')

    def plan(self, ident):
        job = self.status(ident)
        if job['operation'] != 'search' or job['status'] != 'succeeded' or not job['result'].get('selected'):
            raise ValueError('Plan must be a successful search with a selected scene')
        return job['result']

    def search(self, args):
        m = self.example()
        candidates = []
        for prefix in m.scenes(args['tile'], dt.date.fromisoformat(args['start']), dt.date.fromisoformat(args['end'])):
            xml = m.get(m.FILE_URL + prefix + 'MTD_MSIL2A.xml')
            cloud = float(xml_value(xml, 'Cloud_Coverage_Assessment'))
            candidates.append({'scene': prefix.rstrip('/').split('/')[-1], 'prefix': prefix, 'cloud_percent': cloud, 'product_start_time': xml_value(xml, 'PRODUCT_START_TIME')})
        passing = sorted((c for c in candidates if c['cloud_percent'] <= args.get('max_cloud', 20)), key=lambda c: (c['cloud_percent'], c['scene']))
        if not passing:
            return {'provider': 'gcp-public-data-sentinel-2', 'candidates': candidates, 'selected': None}
        selected = passing[0]
        items = [i for i in m.listing(selected['prefix'])[0] if m.wanted(i['name']) or i['name'].endswith('_SCL_20m.jp2')]
        inventory = []
        for item in items:
            relative = item['name'][len(selected['prefix']):]
            safe_path(self.data, selected['scene'] + '/' + relative)
            size = int(item['size'])
            if size < 1:
                raise ValueError('Empty provider object')
            inventory.append({'path': relative, 'url': m.FILE_URL + urllib.parse.quote(item['name'], safe='/'), 'size': size, 'md5': item['md5Hash'], 'generation': item['generation']})
        total = sum(i['size'] for i in inventory)
        if not inventory or total > MAX_BYTES:
            raise ValueError('Empty inventory or scene subset exceeds 2 GiB')
        return {'provider': m.BUCKET, 'candidates': candidates, 'selected': selected, 'files': inventory, 'bytes': total, 'completeness': 'analysis-band-subset-not-complete-SAFE', 'bands': ['B02','B03','B04','B08','B05','B06','B07','B8A','B11','B12','SCL']}

    def download(self, args):
        plan = self.plan(args['plan_id'])
        destination = safe_path(self.data, plan['selected']['scene'])
        destination.mkdir(parents=True, exist_ok=True)
        receipts, transferred = [], 0
        if shutil.disk_usage(self.root).free < plan['bytes'] + 5*1024**3:
            raise ValueError('Insufficient disk space: retain 5 GiB free after transfer')
        for i, item in enumerate(plan['files']):
            path = safe_path(destination, item['path'])
            path.parent.mkdir(parents=True, exist_ok=True)
            # Never trust a size-only cache hit. GCS checksum and immutable generation
            # bind downloads and existing files to the discovered provider object.
            if not path.is_file() or path.stat().st_size != item['size'] or base64.b64encode(digest(path, 'md5')).decode() != item['md5']:
                partial = self.jobs / f"{args['plan_id']}-{i}.part"
                url = item['url'] + '?' + urllib.parse.urlencode({'generation': item['generation']})
                for attempt in range(3):
                    try:
                        count = 0
                        with urllib.request.urlopen(url, timeout=90) as response, partial.open('wb') as out:
                            while block := response.read(1024*1024):
                                count += len(block)
                                if count > item['size']:
                                    raise ValueError('Provider returned more bytes than planned')
                                out.write(block)
                            out.flush()
                            os.fsync(out.fileno())
                        if count != item['size'] or base64.b64encode(digest(partial, 'md5')).decode() != item['md5']:
                            raise ValueError('Provider size/checksum mismatch')
                        partial.replace(path)
                        transferred += count
                        break
                    except Exception:
                        partial.unlink(missing_ok=True)
                        if attempt == 2:
                            raise
                        time.sleep(attempt+1)
            receipts.append({**item, 'sha256': digest(path).hex()})
            print(f"verified {i+1}/{len(plan['files'])}: {item['path']}", flush=True)
            if hasattr(self, 'active_job'):
                current=json.loads(self.job_path(self.active_job).read_text())
                current['progress']={'verified_files':i+1,'total_files':len(plan['files']),'downloaded_bytes':transferred}
                atomic(self.job_path(self.active_job),current)
        manifest = {'plan_id': args['plan_id'], 'scene': plan['selected']['scene'], 'provider': plan['provider'], 'completeness': plan['completeness'], 'files': receipts}
        atomic(destination / 'keeper-acquisition.json', manifest)
        return {'scene': manifest['scene'], 'files': len(receipts), 'bytes': sum(i['size'] for i in receipts), 'downloaded_bytes': transferred, 'manifest': str((destination/'keeper-acquisition.json').relative_to(self.root)), 'completeness': manifest['completeness']}

    def ingest(self, args):
        # API-only publication; never import a database driver or access its stores.
        from datetime import datetime
        import numpy as np
        import rasterio
        from rasterio.enums import Resampling
        from rasterio.warp import transform_bounds
        from geonemo.client import GeoNeMoClient, CatalogRecordDraft, CatalogIngestRequest, CatalogMediaAssetDraft, CatalogMediaManifestDraft, CatalogSearchRequest
        plan = self.plan(args['plan_id'])
        scene = safe_path(self.data, plan['selected']['scene'])
        manifest = json.loads((scene/'keeper-acquisition.json').read_text())
        if manifest['plan_id'] != args['plan_id']:
            raise ValueError('Download receipt belongs to a different plan')
        for item in manifest['files']:
            path = safe_path(scene,item['path'])
            if path.stat().st_size != item['size'] or digest(path).hex() != item['sha256']:
                raise ValueError('Downloaded files changed; download/verify before ingest')
        rgb = scene/'keeper-rgb-20m.tif'
        metadata = ET.parse(scene/'MTD_MSIL2A.xml')
        quant = float(next(e.text for e in metadata.iter() if e.tag.split('}')[-1]=='BOA_QUANTIFICATION_VALUE'))
        offsets = {int(e.attrib['band_id']):float(e.text) for e in metadata.iter() if e.tag.split('}')[-1]=='BOA_ADD_OFFSET'}
        with rasterio.open(next(scene.rglob('*_B04_10m.jp2'))) as ds:
            height, width = ds.height//2, ds.width//2
            profile = ds.profile.copy()
            profile.update(driver='GTiff',width=width,height=height,count=3,dtype='uint8',transform=ds.transform*ds.transform.scale(ds.width/width,ds.height/height),compress='deflate',nodata=0)
            bbox = transform_bounds(ds.crs,'EPSG:4326',*ds.bounds)
        tmp = safe_path(self.root, 'tmp/geonemo-sentinel/'+args['plan_id']+'-rgb.tif')
        try:
            with rasterio.open(tmp,'w',**profile) as out:
                for j,(band,offset_id) in enumerate([('B04',3),('B03',2),('B02',1)],1):
                    with rasterio.open(next(scene.rglob(f'*_{band}_10m.jp2'))) as ds:
                        a = ds.read(1,out_shape=(height,width),resampling=Resampling.bilinear)
                        out.write(np.where(a>0,np.clip((a.astype('float32')+offsets.get(offset_id,0))/quant/.3*254+1,1,255),0).astype('uint8'),j)
            tmp.replace(rgb)
        finally:
            tmp.unlink(missing_ok=True)
        assets = [CatalogMediaAssetDraft(id='rgb',label='True color 20m; clouds retained',roles=('preview','inspection','download'),relative_path=rgb.name,media_type='image/tiff',byte_size=rgb.stat().st_size,sha256=digest(rgb).hex(),resolution_m=20)]
        for n,i in enumerate(manifest['files']):
            if not i['path'].endswith('.jp2'):
                continue
            assets.append(CatalogMediaAssetDraft(id=f'band-{n}',label=Path(i['path']).name,roles=('inspection','download'),relative_path=i['path'],media_type='image/jp2',byte_size=i['size'],sha256=i['sha256']))
        footprint = {'type':'Polygon','coordinates':[[[bbox[0],bbox[1]],[bbox[2],bbox[1]],[bbox[2],bbox[3]],[bbox[0],bbox[3]],[bbox[0],bbox[1]]]]}
        record_id = plan['selected']['scene'].removesuffix('.SAFE').lower()
        media = CatalogMediaManifestDraft(product_root=str(scene.relative_to(self.root)),assets=tuple(assets),preview_asset_id='rgb',default_inspection_asset_id='rgb')
        record = CatalogRecordDraft(id=record_id,source_uri=str(rgb),geometry=footprint,acquired_at=datetime.fromisoformat(xml_value(next(scene.rglob('MTD_TL.xml')).read_bytes(),'SENSING_TIME').replace('Z','+00:00')),text='Sentinel-2 L2A '+plan['selected']['scene'],media=media,metadata={'provider':plan['provider'],'cloud_cover':plan['selected']['cloud_percent'],'completeness':plan['completeness'],'platform':plan['selected']['scene'][:3],'source_scene':plan['selected']['scene'],'classification_validated':False,'is_administrative_clip':False})
        request = CatalogIngestRequest(collection=args['collection'],records=(record,))
        body = request.model_dump_json()
        with GeoNeMoClient(self.api,timeout=90) as client:
            receipt = client.catalog.ingest(request,idempotency_key='keeper-sentinel-'+hashlib.sha256(body.encode()).hexdigest())
            info = client.media.inspect(args['collection'],record_id)
            hits = client.catalog.search(CatalogSearchRequest(collection=args['collection'],bbox=tuple(bbox)))
            if record_id not in {i.id for i in hits.items}:
                raise ValueError('Catalog read-back did not find ingested record')
            preview = client.media.preview(args['collection'],record_id)
            # SDK returns a binary response object; persist via the public response contract.
            content = preview.content if hasattr(preview,'content') else preview
            if not isinstance(content, bytes):
                raise ValueError('Unexpected media preview response')
            preview_path = safe_path(self.root,'resources/images/previews/'+record_id+'.jpg')
            preview_path.parent.mkdir(parents=True,exist_ok=True)
            preview_path.write_bytes(content)
            return {'collection':args['collection'],'record_id':record_id,'persisted':receipt.persisted,'duplicate':receipt.duplicate,'width':info.width,'height':info.height,'crs':str(info.crs),'acquired_at':record.acquired_at.isoformat(),'bbox':list(bbox),'preview':str(preview_path.relative_to(self.root)),'completeness':plan['completeness']}

    def cancel(self, ident):
        job = self.status(ident)
        if job['status'] not in ('queued','running'):
            return job
        pid = job.get('pid')
        if not pid:
            raise ValueError('Worker not initialized; poll status before cancellation')
        command = Path(f'/proc/{pid}/cmdline').read_bytes().split(b'\0')
        if str(Path(__file__).resolve()).encode() not in command or ident.encode() not in command:
            raise ValueError('Worker identity no longer matches; refusing to signal another process')
        os.kill(pid, signal.SIGTERM)
        return {'job_id':ident,'status':'cancelling'}

    def worker(self, ident):
        def stop(signum, frame):
            raise InterruptedError('Cancelled' if signum==signal.SIGTERM else 'Job runtime exceeded 1800 seconds')
        signal.signal(signal.SIGTERM,stop)
        signal.signal(signal.SIGALRM,stop)
        signal.alarm(1800)
        self.active_job=ident
        job = self.status(ident)
        job['pid']=os.getpid()
        atomic(self.job_path(ident),job)
        try:
            with (self.jobs / 'operation.lock').open('a') as lock:
                fcntl.flock(lock, fcntl.LOCK_EX)
                job['status']='running'
                atomic(self.job_path(ident),job)
                job['result']=getattr(self,job['operation'])(job['arguments'])
                job['status']='succeeded'
        except Exception as exc:
            job['status']='cancelled' if isinstance(exc,InterruptedError) else 'failed'
            job['error']=str(exc)[:1500]
            import traceback
            traceback.print_exc()
        finally:
            signal.alarm(0)
        job['finished']=time.time()
        atomic(self.job_path(ident),job)


def tools():
    def tool(name,description,properties,required):
        return {'name':name,'description':description,'inputSchema':{'type':'object','properties':properties,'required':required,'additionalProperties':False}}
    string=lambda description:{'type':'string','description':description}
    return [tool('sentinel_cancel_job','Cancel one durable acquisition job. Stopping a Keeper reply does not cancel already submitted background jobs; call this tool explicitly. Completed files are retained.',{'job_id':string('Job ID to cancel')},['job_id']),tool('sentinel_search','Start a durable public Sentinel-2 L2A search via GeoNeMo public archive helper. Select ONE lowest-cloud scene for an MGRS tile. Poll returned job_id; successful search job ID is plan_id. No download yet.',{'tile':string('MGRS tile, e.g. Xinyang 50SKA; one tile does not cover the whole city'),'start':string('YYYY-MM-DD'),'end':string('YYYY-MM-DD; max 32 days'),'max_cloud':{'type':'number','minimum':0,'maximum':100,'default':20}},['tile','start','end']),tool('sentinel_download','Start durable download and checksum verification for a successful search plan. Ten analysis bands plus SCL and metadata; NOT a full SAFE. Up to 2 GiB. Reuses only checksum-verified files; poll job_id.',{'plan_id':string('Successful search job ID')},['plan_id']),tool('sentinel_ingest','Start GeoNeMo API ingestion of downloaded/verified scene, including 20m RGB and bands, then spatial search, inspect and preview read-back. Requires local GeoNeMo API running. Poll job_id.',{'plan_id':string('Successful search job ID'),'collection':string('Target catalog collection; use a new name to preserve existing records')},['plan_id','collection']),tool('sentinel_job_status','Read a durable job status/result. Wait several seconds between polls. queued/running means still executing, not failure; never report completion until succeeded. Failed jobs include an error.',{'job_id':string('ID returned by a start tool'),'wait_seconds':{'type':'number','minimum':0,'maximum':10,'default':5}},['job_id'])]


def serve(bridge):
    for line in sys.stdin:
        request=json.loads(line)
        if 'id' not in request:
            continue
        try:
            method=request['method']
            if method=='initialize':
                result={'protocolVersion':'2025-06-18','capabilities':{'tools':{}},'serverInfo':{'name':'keeper-geonemo-sentinel','version':'1.0'}}
            elif method=='tools/list':
                result={'tools':tools()}
            elif method=='tools/call':
                p=request['params'];name=p['name'];args=p.get('arguments',{})
                if name=='sentinel_job_status':
                    wait=args.get('wait_seconds',5)
                    if isinstance(wait,bool) or not isinstance(wait,(int,float)) or not 0<=wait<=10:
                        raise ValueError('wait_seconds must be 0-10')
                    value=bridge.status(args['job_id'])
                    if value['status'] in ('queued','running'):
                        time.sleep(wait)
                        value=bridge.status(args['job_id'])
                elif name=='sentinel_cancel_job':
                    value=bridge.cancel(args['job_id'])
                elif name in ('sentinel_search','sentinel_download','sentinel_ingest'):
                    value=bridge.start(name.removeprefix('sentinel_'),args)
                else:
                    raise ValueError('Unknown tool')
                result={'content':[{'type':'text','text':json.dumps(value,ensure_ascii=False)}],'isError':False}
            elif method=='ping':
                result={}
            else:
                raise ValueError('Unsupported MCP method')
        except Exception as exc:
            result={'content':[{'type':'text','text':str(exc)[:1500]}],'isError':True}
        print(json.dumps({'jsonrpc':'2.0','id':request['id'],'result':result}),flush=True)


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--project-root',required=True)
    parser.add_argument('--geonemo-root',required=True)
    parser.add_argument('--api',default='http://127.0.0.1:8101')
    parser.add_argument('--worker')
    args=parser.parse_args()
    bridge=Bridge(args.project_root,args.geonemo_root,args.api)
    if args.worker:
        bridge.worker(args.worker)
    else:
        serve(bridge)


if __name__=='__main__':
    main()
