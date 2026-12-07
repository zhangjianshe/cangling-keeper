#!/usr/bin/env python3
"""Project-scoped PPTX editing and LibreOffice rendering. JSON-lines MCP stdio."""
from __future__ import annotations
import argparse
import base64
import hashlib
import io
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import uuid
import zipfile
import xml.etree.ElementTree as ET
from PIL import Image
from pptx import Presentation
from pptx.enum.shapes import MSO_SHAPE_TYPE

MAX_FILE = 100 * 1024**2

def digest(path):
    with path.open('rb') as f:
        return hashlib.file_digest(f, 'sha256').hexdigest()


def replace_paragraph(paragraph, old, new):
    """Replace across run boundaries, retaining unaffected formatting and text."""
    if not old:
        raise ValueError('old text must not be empty')
    text = ''.join(r.text for r in paragraph.runs)
    positions = []; start = 0
    while (pos := text.find(old, start)) >= 0:
        positions.append(pos); start = pos + len(old)
    for pos in reversed(positions):
        cursor = 0; inserted = False
        for run in paragraph.runs:
            value = run.text; end = cursor + len(value)
            if end > pos and cursor < pos + len(old):
                left = max(0, pos - cursor); right = min(len(value), pos + len(old) - cursor)
                run.text = value[:left] + (new if not inserted else '') + value[right:]
                inserted = True
            cursor = end
    return len(positions)


def shapes(items):
    for shape in items:
        yield shape
        if shape.shape_type == MSO_SHAPE_TYPE.GROUP:
            yield from shapes(shape.shapes)


def paragraphs(shape):
    if shape.has_text_frame:
        yield from shape.text_frame.paragraphs
    if shape.has_table:
        for row in shape.table.rows:
            for cell in row.cells:
                if not cell.is_spanned:
                    yield from cell.text_frame.paragraphs


class Bridge:
    def __init__(self, root):
        self.root = Path(root).absolute()
        if not self.root.is_dir() or any(p.is_symlink() for p in (self.root, *self.root.parents)):
            raise ValueError('Project root must be an existing directory without symlinks')

    def path(self, value, exists=True):
        if not isinstance(value, str) or not value or '\\' in value:
            raise ValueError('Use a project-relative path')
        rel = Path(value)
        if rel.is_absolute() or '..' in rel.parts:
            raise ValueError('Path must remain inside this project')
        path = self.root / rel
        for parent in (path, *path.parents):
            if parent.is_symlink():
                raise ValueError('Symlink paths are not supported')
            if parent == self.root:
                break
        if exists and (not path.is_file() or path.stat().st_size > MAX_FILE):
            raise ValueError('Input must be an existing file of at most 100 MiB')
        return path

    def deck(self, value):
        path = self.path(value)
        if path.suffix.lower() != '.pptx':
            raise ValueError('Only .pptx files are supported; use a .pptx as template')
        with zipfile.ZipFile(path) as archive:
            info = archive.infolist()
            if len(info) > 10000 or sum(i.file_size for i in info) > 300 * 1024**2:
                raise ValueError('Presentation package exceeds expansion limits')
            for item in info:
                name = item.filename.lower()
                if 'vbaproject' in name or '/activex/' in name or '/embeddings/' in name:
                    raise ValueError('Macros, ActiveX and embedded objects are not supported')
                if name.endswith('.rels'):
                    for relation in ET.fromstring(archive.read(item)):
                        if relation.get('TargetMode') == 'External' and not relation.get('Type', '').endswith('/hyperlink'):
                            raise ValueError('Externally linked media/data are not supported; embed them first')
        prs = Presentation(path)
        if not 1 <= len(prs.slides) <= 100:
            raise ValueError('Presentation must have 1–100 slides')
        return path, prs

    def destination(self, value, suffix):
        path = self.path(value, exists=False)
        if path.suffix.lower() != suffix or path.exists():
            raise ValueError('Output must be a NEW ' + suffix + ' file; originals/existing files cannot be overwritten')
        path.parent.mkdir(parents=True, exist_ok=True)
        return path

    def publish(self, data, output):
        # Exclusive create also rejects races that create the output after validation.
        try:
            with output.open('xb') as f:
                f.write(data); f.flush(); os.fsync(f.fileno())
        except FileExistsError:
            raise ValueError('Output already exists; choose a new path')
        return {'path': str(output.relative_to(self.root)), 'bytes': output.stat().st_size, 'sha256': digest(output)}

    def inspect(self, path, slide=None):
        source, prs = self.deck(path)
        result = []
        indexes = range(min(10, len(prs.slides))) if slide is None else [self.index(prs, slide)]
        for index in indexes:
            rows = []
            for shape in shapes(prs.slides[index].shapes):
                row = {'shape_id': shape.shape_id, 'name': shape.name, 'type': str(shape.shape_type),
                       'bounds_emu': [shape.left, shape.top, shape.width, shape.height]}
                text = '\n'.join(p.text for p in paragraphs(shape))
                if text:
                    row['text'] = text[:12000]; row['text_truncated'] = len(text) > 12000
                if shape.shape_type == MSO_SHAPE_TYPE.PICTURE:
                    row['image'] = {'format': shape.image.ext, 'pixels': shape.image.size,
                                    'sha256': hashlib.sha256(shape.image.blob).hexdigest()}
                rows.append(row)
                if len(rows) > 1000:
                    raise ValueError('Too many shapes on a slide')
            result.append({'slide': index + 1, 'shapes': rows})
        value = {'path': path, 'sha256': digest(source), 'slide_count': len(prs.slides), 'slides': result,
                 'has_more': slide is None and len(prs.slides) > 10, 'next_slide': 11 if slide is None and len(prs.slides) > 10 else None}
        if len(json.dumps(value)) > 1500000:
            raise ValueError('Inspection too large; request one slide at a time')
        return value

    @staticmethod
    def index(prs, slide):
        if isinstance(slide, bool) or not isinstance(slide, int) or not 1 <= slide <= len(prs.slides):
            raise ValueError('slide must be a valid 1-based page number')
        return slide - 1

    def edit(self, path, output, text_edits=None, image_edits=None):
        source, prs = self.deck(path); target = self.destination(output, '.pptx')
        original = digest(source); changes = []
        text_edits = text_edits or []; image_edits = image_edits or []
        if not isinstance(text_edits, list) or not isinstance(image_edits, list) or len(text_edits) + len(image_edits) > 200:
            raise ValueError('At most 200 edits per call')
        def find(edit):
            slide = prs.slides[self.index(prs, edit['slide'])]
            return next((s for s in shapes(slide.shapes) if s.shape_id == edit['shape_id']), None)
        for edit in text_edits:
            shape = find(edit)
            if shape is None: raise ValueError('Text shape not found; inspect the deck first')
            old = edit['old']; new = edit['new']
            if not isinstance(old, str) or not old or not isinstance(new, str) or len(new) > 100000:
                raise ValueError('Invalid text replacement')
            count = sum(replace_paragraph(p, old, new) for p in paragraphs(shape))
            if not count: raise ValueError('Old text not found in selected shape')
            changes.append({'slide': edit['slide'], 'shape_id': edit['shape_id'], 'text_matches': count})
        for edit in image_edits:
            shape = find(edit)
            if shape is None or shape.shape_type != MSO_SHAPE_TYPE.PICTURE:
                raise ValueError('Selected shape is not a picture')
            image = self.path(edit['image'])
            with Image.open(image) as check:
                if check.width * check.height > 40000000: raise ValueError('Replacement image exceeds 40 megapixels')
                check.verify()
            _, rid = shape.part.get_or_add_image_part(str(image))
            shape._pic.blipFill.blip.rEmbed = rid
            changes.append({'slide': edit['slide'], 'shape_id': edit['shape_id'], 'image': edit['image']})
        buffer = io.BytesIO(); prs.save(buffer)
        result = self.publish(buffer.getvalue(), target)
        result.update({'changes': changes, 'source_sha256': original, 'source_preserved': digest(source) == original})
        return result

    def pdf(self, path, directory):
        source, _ = self.deck(path)
        executable = shutil.which('libreoffice') or shutil.which('soffice')
        if not executable: raise ValueError('LibreOffice is required for PDF export and previews')
        shutil.copyfile(source, directory / 'input.pptx')
        env = os.environ.copy(); env['HOME'] = str(directory)
        proc = subprocess.run([executable, '-env:UserInstallation=' + (directory / 'profile').as_uri(),
                               '--headless', '--nologo', '--nodefault', '--norestore', '--convert-to',
                               'pdf:impress_pdf_Export', '--outdir', str(directory), str(directory / 'input.pptx')],
                              cwd=directory, env=env, capture_output=True, timeout=60)
        output = directory / 'input.pdf'
        if proc.returncode or not output.is_file():
            raise ValueError('LibreOffice PDF conversion failed: ' + proc.stderr.decode(errors='replace')[-1000:])
        return output

    def workspace(self):
        path = self.path('tmp/ppt-workbench', exists=False); path.mkdir(parents=True, exist_ok=True)
        return tempfile.TemporaryDirectory(prefix='render-', dir=path)

    def export(self, path, output, format):
        if format == 'pptx': return self.edit(path, output)
        if format != 'pdf': raise ValueError('format must be pptx or pdf')
        target = self.destination(output, '.pdf'); source = self.path(path); original = digest(source)
        with self.workspace() as temp:
            pdf = self.pdf(path, Path(temp)); result = self.publish(pdf.read_bytes(), target)
        result['source_preserved'] = digest(source) == original
        return result

    def preview(self, path, slide=None):
        _, prs = self.deck(path)
        if slide is None and len(prs.slides) > 10:
            raise ValueError('For decks over 10 slides, preview one slide per call')
        indexes = list(range(len(prs.slides))) if slide is None else [self.index(prs, slide)]
        executable = shutil.which('pdftoppm')
        if not executable: raise ValueError('Poppler pdftoppm is required for PNG previews')
        folder = self.path('resources/presentations/previews/' + uuid.uuid4().hex, exists=False)
        folder.mkdir(parents=True)
        pages = []
        with self.workspace() as temp:
            pdf = self.pdf(path, Path(temp))
            for index in indexes:
                prefix = folder / ('slide-%03d' % (index + 1))
                subprocess.run([executable, '-f', str(index + 1), '-l', str(index + 1), '-singlefile',
                                '-scale-to', '1400', '-png', str(pdf), str(prefix)],
                               check=True, capture_output=True, timeout=20)
                image = prefix.with_suffix('.png')
                pages.append({'slide': index + 1, 'path': str(image.relative_to(self.root)), 'sha256': digest(image)})
        return {'pages': pages, 'slide_count': len(prs.slides)}

    def call(self, name, args):
        if name == 'ppt_inspect': return self.inspect(**args)
        if name == 'ppt_edit': return self.edit(**args)
        if name == 'ppt_apply_template':
            return self.edit(args['template'], args['output'], args.get('text_edits'), args.get('image_edits'))
        if name == 'ppt_preview': return self.preview(**args)
        if name == 'ppt_export': return self.export(**args)
        raise ValueError('Unknown tool')


def tools():
    string = {'type': 'string'}
    selector = {'slide': {'type': 'integer', 'minimum': 1}, 'shape_id': {'type': 'integer'}}
    text = {'type': 'array', 'maxItems': 200, 'items': {'type': 'object', 'additionalProperties': False,
            'properties': {**selector, 'old': string, 'new': string}, 'required': ['slide', 'shape_id', 'old', 'new']}}
    images = {'type': 'array', 'maxItems': 200, 'items': {'type': 'object', 'additionalProperties': False,
            'properties': {**selector, 'image': string}, 'required': ['slide', 'shape_id', 'image']}}
    definitions = [
        ('ppt_inspect', '读取PPTX页数、文字、表格和图片对象ID，默认前10页，其他页用slide；不修改文件。', {'path': string, 'slide': {'type': 'integer'}}, ['path']),
        ('ppt_edit', '按页码和对象ID替换文字/图片，另存新PPTX，保留原稿。', {'path': string, 'output': string, 'text_edits': text, 'image_edits': images}, ['path', 'output']),
        ('ppt_apply_template', '复制本地PPTX模板并填充文字图片；保留模板母版，另存新文件。', {'template': string, 'output': string, 'text_edits': text, 'image_edits': images}, ['template', 'output']),
        ('ppt_preview', 'LibreOffice转PDF再逐页生成PNG；返回项目资源路径，超过10页须指定slide逐页预览。', {'path': string, 'slide': {'type': 'integer'}}, ['path']),
        ('ppt_export', '导出新PPTX或PDF，拒绝覆盖任何已有文件。', {'path': string, 'output': string, 'format': {'type': 'string', 'enum': ['pptx', 'pdf']}}, ['path', 'output', 'format'])]
    return [{'name': n, 'description': d, 'inputSchema': {'type': 'object', 'additionalProperties': False, 'properties': p, 'required': r}} for n, d, p, r in definitions]


def serve(bridge):
    for line in sys.stdin:
        try:
            request = json.loads(line)
            if request.get('id') is None: continue
            method = request['method']
            if method == 'initialize':
                result = {'protocolVersion': request.get('params', {}).get('protocolVersion', '2025-06-18'), 'capabilities': {'tools': {}}, 'serverInfo': {'name': 'keeper-ppt', 'version': '1.0.0'}}
            elif method == 'tools/list': result = {'tools': tools()}
            elif method == 'ping': result = {}
            elif method == 'tools/call':
                params = request['params']; args = params.get('arguments', {})
                try:
                    value = bridge.call(params['name'], args)
                    content = [{'type': 'text', 'text': json.dumps(value, ensure_ascii=False)}]
                    # One selected page is also supplied as an MCP image for visual inspection.
                    if params['name'] == 'ppt_preview' and len(value['pages']) == 1:
                        image = bridge.path(value['pages'][0]['path'])
                        content.append({'type': 'image', 'mimeType': 'image/png', 'data': base64.b64encode(image.read_bytes()).decode()})
                    result = {'content': content, 'isError': False}
                except Exception as error:
                    result = {'content': [{'type': 'text', 'text': str(error)[:1500]}], 'isError': True}
            else:
                print(json.dumps({'jsonrpc': '2.0', 'id': request['id'], 'error': {'code': -32601, 'message': 'Method not found'}}), flush=True); continue
            print(json.dumps({'jsonrpc': '2.0', 'id': request['id'], 'result': result}), flush=True)
        except (ValueError, KeyError, TypeError) as error:
            print(json.dumps({'jsonrpc': '2.0', 'id': None, 'error': {'code': -32600, 'message': str(error)[:200]}}), flush=True)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--project-root', required=True)
    serve(Bridge(parser.parse_args().project_root))
