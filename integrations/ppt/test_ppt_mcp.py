#!/usr/bin/env python3
import hashlib
import importlib.util
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
import zipfile
from PIL import Image
from pptx import Presentation
from pptx.util import Inches, Pt

spec = importlib.util.spec_from_file_location('ppt_bridge', Path(__file__).with_name('ppt_mcp.py'))
module = importlib.util.module_from_spec(spec); spec.loader.exec_module(module)


def fixture(root):
    Image.new('RGB', (480, 240), '#2563eb').save(root/'original.png')
    Image.new('RGB', (480, 240), '#16a34a').save(root/'replacement.png')
    prs = Presentation(); prs.slide_width = Inches(10); prs.slide_height = Inches(5.625)
    slide = prs.slides.add_slide(prs.slide_layouts[6])
    box = slide.shapes.add_textbox(Inches(.6), Inches(.4), Inches(9), Inches(.8))
    p = box.text_frame.paragraphs[0]
    r = p.add_run(); r.text = '{{TI'; r.font.size = Pt(30); r.font.bold = True
    r = p.add_run(); r.text = 'TLE}}'; r.font.size = Pt(30)
    picture = slide.shapes.add_picture(str(root/'original.png'), Inches(.6), Inches(1.7), width=Inches(4.5))
    slide2 = prs.slides.add_slide(prs.slide_layouts[6])
    table = slide2.shapes.add_table(2, 2, Inches(.6), Inches(.7), Inches(8.5), Inches(2)).table
    table.cell(0, 0).text = 'Item'; table.cell(0, 1).text = 'Status'
    table.cell(1, 0).text = 'Source retained'; table.cell(1, 1).text = '{{STATUS}}'
    prs.save(root/'template.pptx')
    return box.shape_id, picture.shape_id


class Tests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(); self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name); self.title, self.picture = fixture(self.root)
        self.bridge = module.Bridge(self.root)

    def test_complete_real_conversion_and_original_preservation(self):
        original = module.digest(self.root/'template.pptx')
        data = self.bridge.inspect('template.pptx'); self.assertEqual(2, data['slide_count'])
        result = self.bridge.call('ppt_apply_template', {'template':'template.pptx','output':'resources/presentations/report.pptx',
            'text_edits':[{'slide':1,'shape_id':self.title,'old':'{{TITLE}}','new':'Keeper PPT validation'},
                          {'slide':2,'shape_id':2,'old':'{{STATUS}}','new':'Verified'}]})
        self.assertTrue(result['source_preserved'])
        self.bridge.edit(result['path'], 'resources/presentations/final.pptx', image_edits=[{'slide':1,'shape_id':self.picture,'image':'replacement.png'}])
        final = Presentation(self.root/'resources/presentations/final.pptx')
        self.assertEqual('Keeper PPT validation',final.slides[0].shapes[0].text)
        self.assertTrue(final.slides[0].shapes[0].text_frame.paragraphs[0].runs[0].font.bold)
        self.assertEqual('Verified',final.slides[1].shapes[0].table.cell(1,1).text)
        self.assertEqual(hashlib.sha256((self.root/'replacement.png').read_bytes()).hexdigest(),hashlib.sha256(final.slides[0].shapes[1].image.blob).hexdigest())
        before=Presentation(self.root/'template.pptx').slides[0].shapes[1];after=final.slides[0].shapes[1]
        self.assertEqual((before.left,before.top,before.width,before.height),(after.left,after.top,after.width,after.height))
        pages=self.bridge.preview('resources/presentations/final.pptx')['pages'];self.assertEqual(2,len(pages))
        for p in pages:
            with Image.open(self.root/p['path']) as image:self.assertGreater(image.width,500)
        pdf=self.bridge.export('resources/presentations/final.pptx','resources/presentations/final.pdf','pdf')
        self.assertTrue((self.root/pdf['path']).read_bytes().startswith(b'%PDF'))
        text=subprocess.check_output(['pdftotext',str(self.root/pdf['path']),'-']).decode()
        self.assertIn('Keeper PPT validation',text);self.assertIn('Verified',text)
        self.bridge.export('resources/presentations/final.pptx','resources/presentations/delivery.pptx','pptx')
        self.assertEqual(original,module.digest(self.root/'template.pptx'))

    def test_boundary_and_no_overwrite(self):
        for path in ('../outside.pptx','/etc/passwd','x/../../outside.pptx'):
            with self.assertRaises(ValueError):self.bridge.inspect(path)
        (self.root/'linked.pptx').symlink_to(self.root/'template.pptx')
        with self.assertRaises(ValueError):self.bridge.inspect('linked.pptx')
        with self.assertRaises(ValueError):self.bridge.edit('template.pptx','template.pptx')
        with self.assertRaises(ValueError):self.bridge.edit('template.pptx','new.pptx',text_edits=[{'slide':1,'shape_id':999,'old':'x','new':'y'}])
        self.assertFalse((self.root/'new.pptx').exists())
        with self.assertRaises(ValueError):self.bridge.inspect('template.pptx',True)
        with self.assertRaises(ValueError):self.bridge.edit('template.pptx','new.pptx',text_edits=[{'slide':1,'shape_id':self.title,'old':'','new':'y'}])

    def test_reject_active_and_external_media(self):
        for name,data in [('ppt/embeddings/object.bin',b'unsafe'),('ppt/_rels/external.xml.rels',b'<Relationships><Relationship TargetMode="External" Type="x/image" Target="file:///etc/passwd"/></Relationships>')]:
            path=self.root/'unsafe.pptx'
            with zipfile.ZipFile(self.root/'template.pptx') as source,zipfile.ZipFile(path,'w') as dest:
                for item in source.infolist():dest.writestr(item,source.read(item))
                dest.writestr(name,data)
            with self.assertRaises(ValueError):self.bridge.inspect('unsafe.pptx')

    def test_large_deck_requires_paged_inspection_and_preview(self):
        deck=Presentation(self.root/'template.pptx')
        for _ in range(9):deck.slides.add_slide(deck.slide_layouts[6])
        deck.save(self.root/'large.pptx')
        value=self.bridge.inspect('large.pptx')
        self.assertEqual(10,len(value['slides']));self.assertTrue(value['has_more']);self.assertEqual(11,value['next_slide'])
        self.assertEqual(11,self.bridge.inspect('large.pptx',11)['slides'][0]['slide'])
        with self.assertRaises(ValueError):self.bridge.preview('large.pptx')

    def test_stdio_protocol_and_error_isolation(self):
        p=subprocess.Popen([sys.executable,str(Path(__file__).with_name('ppt_mcp.py')),'--project-root',str(self.root)],stdin=subprocess.PIPE,stdout=subprocess.PIPE,text=True)
        self.addCleanup(lambda: (p.terminate(),p.wait(timeout=5)) if p.poll() is None else None)
        def request(n,method,params={}):
            p.stdin.write(json.dumps({'jsonrpc':'2.0','id':n,'method':method,'params':params})+'\n');p.stdin.flush();return json.loads(p.stdout.readline())
        self.assertIn('serverInfo',request(1,'initialize')['result'])
        self.assertEqual(5,len(request(2,'tools/list')['result']['tools']))
        self.assertTrue(request(3,'tools/call',{'name':'ppt_inspect','arguments':{'path':'../escape.pptx'}})['result']['isError'])
        self.assertFalse(request(4,'tools/call',{'name':'ppt_inspect','arguments':{'path':'template.pptx'}})['result']['isError'])
        result=request(5,'tools/call',{'name':'ppt_preview','arguments':{'path':'template.pptx','slide':1}})['result']
        self.assertEqual('image',result['content'][1]['type']);self.assertFalse(result['isError'])
        p.terminate();p.wait(timeout=5);p.stdin.close();p.stdout.close()


if __name__=='__main__':unittest.main()
