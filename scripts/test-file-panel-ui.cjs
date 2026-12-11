const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { JSDOM } = require('jsdom');

const root = path.resolve(__dirname, '..');
const flush = () => new Promise(resolve => setTimeout(resolve, 0));

async function runPanelTests() {
  const dom = new JSDOM(
    '<!doctype html><main id="agent-main"><header class="agent-header"><button id="agent-session-title"></button><div class="agent-header-tools"><button id="agent-guidance-open" class="guidance-trigger">技能列表</button><button class="guidance-trigger">项目数据</button><button id="thread-directory-toggle">会话</button></div><div class="agent-header-modes"></div></header><div class="agent-thread-body"></div><footer class="agent-compose-area"></footer><section class="keeper-project-browser hidden" aria-label="项目数据"></section></main>',
    { url: 'http://127.0.0.1:7801/', runScripts: 'outside-only' }
  );
  const w = dom.window;
  const d = w.document;
  w.EventSource = class {
    constructor() {}
    addEventListener() {}
    close() {}
  };
  let revoked = 0;
  w.URL.createObjectURL = () => 'blob:file-panel-image';
  w.URL.revokeObjectURL = () => { revoked++; };

  for (const file of ['vendor/marked.js', 'vendor/purify.min.js', 'vendor/highlight.min.js', 'vendor/katex/katex.min.js', 'markdown.js', 'earth-panel.js', 'file-panel.js']) {
    w.eval(fs.readFileSync(path.join(root, 'ui', file), 'utf8'));
  }

  const browseCalls = [];
  let deferredRead = null;
  const files = {
    'main:docs/report.md': '# 项目报告\n\n<script>alert(1)</script>\n\n[查看页面](../demo.html)',
    'main:demo.html': '<!doctype html><html><body><h1>可视化</h1><script>window.x=1</script></body></html>',
    'extra:notes.md': '# 附加目录笔记',
  };
  const agent = {
    projects: [
      { id: 'p1', name: 'Project One', directory: '/tmp/p1' },
      { id: 'p2', name: 'Project Two', directory: '/tmp/p2' },
    ],
    project: 'p1',
    identityEpoch: 0,
    ownerKey: 'guest',
    detail: { session: { projectId: 'p1' } },
  };
  const invoke = async (command, args = {}) => {
    if (command === 'agent_earth_get') {
      return { revision: 0, camera: { longitude: 108, latitude: 34, height: 1000000 }, layers: { source: 0, boundaries: true, graticule: false }, overlays: [], images: [] };
    }
    if (command === 'agent_earth_ack') return { ok: true };
    if (command === 'agent_project_roots') {
      return args.projectId === 'p1'
        ? [{ id: 'main', name: '主目录', directory: '/tmp/p1', primary: true }, { id: 'extra', name: '附加目录', directory: '/tmp/extra', primary: false }]
        : [{ id: 'main', name: '主目录', directory: '/tmp/p2', primary: true }];
    }
    if (command === 'agent_project_browse') {
      browseCalls.push(args);
      if (args.action === 'list') {
        if (args.path === 'docs') return { entries: [{ name: 'report.md', type: 'file', size: 80 }] };
        if (args.rootId === 'extra') return { entries: [{ name: 'notes.md', type: 'file', size: 24 }] };
        return {
          entries: [
            { name: 'docs', type: 'directory', size: 0 },
            { name: 'demo.html', type: 'file', size: 96 },
            { name: 'chart.svg', type: 'file', size: 40 },
          ],
        };
      }
      if (args.action === 'image') {
        return { mimeType: 'image/svg+xml', data: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>').toString('base64'), size: 40 };
      }
      if (args.action === 'edit') {
        if (deferredRead) return new Promise(resolve => { deferredRead = resolve; });
        const key = `${args.rootId || 'main'}:${args.path}`;
        if (!(key in files)) throw new Error('文件不存在');
        return { content: files[key], sha256: 'abc', editable: true };
      }
    }
    return {};
  };

  agent.earth = w.createKeeperEarth({ agent, invoke, showConversation() {} });
  agent.filePanel = w.createKeeperFilePanel({ agent, invoke, showConversation() {} });
  w.eval(fs.readFileSync(path.join(root, 'ui/header-views.js'), 'utf8'));
  await flush();

  // Top-right group should have 4 buttons in order: [Earth split, File browser, Maximize right pane, Open right pane in new window].
  const rightButtons = [...d.querySelectorAll('.agent-header-modes .earth-mode-option')];
  assert.deepEqual(
    rightButtons.map(btn => btn.getAttribute('aria-label')),
    ['对话并列', '文件浏览', '最大化右侧窗口', '新窗口打开']
  );
  const chatBtn = d.querySelector('.earth-mode-option[aria-label="仅对话"]');
  const earthBtn = rightButtons[0];
  const fileBtn = rightButtons[1];
  const fullBtn = rightButtons[2];
  const popoutBtn = rightButtons[3];
  assert.equal(chatBtn.getAttribute('aria-pressed'), 'true');
  assert.equal(earthBtn.getAttribute('aria-pressed'), 'false');
  assert.equal(fileBtn.getAttribute('aria-pressed'), 'false');
  assert.equal(fullBtn.disabled, true, 'maximize button disabled when right pane is closed');
  assert.equal(popoutBtn.disabled, true, 'popout button disabled when right pane is closed');
  assert.equal(fullBtn.querySelector('path').getAttribute('d'), 'M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5');
  assert.equal(popoutBtn.querySelector('path').getAttribute('d'), 'M14 4h6v6M20 4l-9 9M18 13v5a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h5');

  // Toggle open file browser from top-right button -> defaults to "本次对话" tab.
  agent.filePanel.setSessionFiles([{ path: 'docs/report.md', rootId: 'main', workspaceDirectory: '' }]);
  fileBtn.click();
  for (let i = 0; i < 6; i++) await flush();
  assert(agent.filePanel.isOpen());
  assert(d.querySelector('.agent-content-workspace').classList.contains('has-file-panel'));
  assert(!d.querySelector('.agent-chat-column').hidden);
  assert(!d.querySelector('.keeper-file-panel').classList.contains('hidden'));
  assert(!d.querySelector('.file-panel-list').hidden);
  assert.equal(fileBtn.getAttribute('aria-pressed'), 'true');
  assert.equal(chatBtn.getAttribute('aria-pressed'), 'false');
  assert.equal(fullBtn.disabled, false);
  assert.equal(popoutBtn.disabled, false);
  assert.equal(fullBtn.getAttribute('aria-pressed'), 'false');
  assert.equal(d.querySelector('.file-panel-list-tab[data-scope="session"]').getAttribute('aria-selected'), 'true');
  assert.equal(d.querySelectorAll('.file-panel-entry').length, 1);
  assert.equal(d.querySelector('.file-panel-entry').dataset.path, 'docs/report.md');

  // Maximize File Browser via generic Fullscreen button, then restore split!
  fullBtn.click();
  assert.equal(agent.filePanel.isFull(), true);
  assert.equal(d.querySelector('.agent-chat-column').hidden, true);
  assert.equal(fullBtn.getAttribute('aria-pressed'), 'true');
  assert.equal(fileBtn.getAttribute('aria-pressed'), 'true');
  fullBtn.click();
  assert.equal(agent.filePanel.isFull(), false);
  assert.equal(d.querySelector('.agent-chat-column').hidden, false);
  assert.equal(fullBtn.getAttribute('aria-pressed'), 'false');

  // Switch to "项目目录" tab to browse full project files.
  d.querySelector('.file-panel-list-tab[data-scope="project"]').click();
  for (let i = 0; i < 6; i++) await flush();
  assert.equal(d.querySelector('.file-panel-list-tab[data-scope="project"]').getAttribute('aria-selected'), 'true');
  assert.equal(d.querySelectorAll('.file-panel-entry').length, 3);

  // Open Markdown file in right split pane -> preview by default, strips scripts, relative link opens HTML!
  await agent.filePanel.openFile(agent.projects[0], 'docs/report.md', 'main');
  for (let i = 0; i < 6; i++) await flush();
  assert.equal(d.querySelector('.file-panel-markdown h1').textContent, '项目报告');
  assert.equal(d.querySelector('.file-panel-markdown script'), null);
  assert(!d.querySelector('.file-panel-modes').hidden);
  assert.equal(d.querySelector('.file-panel-modes [data-mode="preview"]').getAttribute('aria-pressed'), 'true');

  // Switch to source view and back to preview.
  d.querySelector('.file-panel-modes [data-mode="source"]').click();
  assert(!d.querySelector('.file-panel-source-wrap').hidden);
  assert(d.querySelector('.file-panel-source').textContent.includes('# 项目报告'));
  d.querySelector('.file-panel-modes [data-mode="preview"]').click();
  assert(!d.querySelector('.file-panel-markdown').hidden);

  // Switching to another file must keep previous content visible while loading (no empty-state flash, no status bar jump).
  deferredRead = true;
  const switching = agent.filePanel.openFile(agent.projects[0], 'demo.html', 'main');
  await flush();
  assert.equal(d.querySelector('.file-panel-empty').hidden, true, 'must not flash empty hint while loading next file');
  assert.equal(d.querySelector('.file-panel-status').hidden, true, 'must not immediately unhide status bar and shift layout');
  assert.equal(d.querySelector('.file-panel-markdown h1').textContent, '项目报告', 'previous file stays visible until next file arrives');
  if (typeof deferredRead === 'function') deferredRead({ content: files['main:demo.html'], sha256: 'abc', editable: true });
  deferredRead = null;
  await switching;
  for (let i = 0; i < 4; i++) await flush();

  // Clicking relative link inside Markdown preview opens demo.html in sandboxed iframe!
  await agent.filePanel.openFile(agent.projects[0], 'docs/report.md', 'main');
  for (let i = 0; i < 4; i++) await flush();
  d.querySelector('.file-panel-markdown a').click();
  for (let i = 0; i < 6; i++) await flush();
  const iframe = d.querySelector('.file-panel-html-frame');
  assert(iframe, 'HTML preview must render inside an iframe');
  assert.equal(iframe.getAttribute('sandbox'), 'allow-scripts', 'HTML preview sandbox must NOT include allow-same-origin');
  assert.equal(iframe.getAttribute('referrerpolicy'), 'no-referrer');
  assert(iframe.srcdoc.includes('<h1>可视化</h1>'));
  // Switch HTML to source view removes iframe.
  d.querySelector('.file-panel-modes [data-mode="source"]').click();
  assert.equal(d.querySelector('.file-panel-html-frame'), null);
  assert(d.querySelector('.file-panel-source').textContent.includes('<h1>可视化</h1>'));

  // Open file in attached root.
  await agent.filePanel.openFile(agent.projects[0], 'notes.md', 'extra');
  for (let i = 0; i < 6; i++) await flush();
  assert.equal(d.querySelector('.file-panel-markdown h1').textContent, '附加目录笔记');
  assert.equal(d.querySelector('.file-panel-root-select').value, 'extra');

  // Open image and verify blob URL revocation on switch/close.
  await agent.filePanel.openFile(agent.projects[0], 'chart.svg', 'main');
  for (let i = 0; i < 6; i++) await flush();
  assert.equal(d.querySelector('.file-panel-image img').getAttribute('src'), 'blob:file-panel-image');

  // Clicking generic popout button while File Browser is open opens /file-window.html and closes split pane!
  let openedUrl = '';
  w.open = url => { openedUrl = url; };
  popoutBtn.click();
  for (let i = 0; i < 4; i++) await flush();
  assert(openedUrl.includes('/file-window.html'), 'popout opens file-window.html for File Browser');
  assert(openedUrl.includes('project=p1'));
  assert(openedUrl.includes('file=chart.svg'));
  assert(!agent.filePanel.isOpen());
  assert(revoked >= 1);
  assert.equal(fullBtn.disabled, true);
  assert.equal(popoutBtn.disabled, true);

  // Opening Earth enables maximize & popout for Earth!
  earthBtn.click();
  for (let i = 0; i < 4; i++) await flush();
  assert(agent.earth.isSplit());
  assert.equal(earthBtn.getAttribute('aria-pressed'), 'true');
  assert.equal(fileBtn.getAttribute('aria-pressed'), 'false');
  assert.equal(fullBtn.disabled, false);
  assert.equal(popoutBtn.disabled, false);
  assert.equal(fullBtn.getAttribute('aria-pressed'), 'false');

  // Generic maximize button maximizes Earth and toggles back to split!
  fullBtn.click();
  for (let i = 0; i < 4; i++) await flush();
  assert(!agent.earth.isSplit());
  assert.equal(d.querySelector('.agent-chat-column').hidden, true);
  assert.equal(fullBtn.getAttribute('aria-pressed'), 'true');
  fullBtn.click();
  for (let i = 0; i < 4; i++) await flush();
  assert(agent.earth.isSplit());
  assert.equal(d.querySelector('.agent-chat-column').hidden, false);
  assert.equal(fullBtn.getAttribute('aria-pressed'), 'false');

  // Generic popout button opens /earth-window.html when Earth is active!
  openedUrl = '';
  popoutBtn.click();
  for (let i = 0; i < 4; i++) await flush();
  assert(openedUrl.includes('/earth-window.html'), 'popout opens earth-window.html for Earth');
  assert.equal(fullBtn.disabled, true);
  assert.equal(popoutBtn.disabled, true);

  // Opening file panel hides Earth cleanly.
  await agent.earth.setDisplayMode('split', agent.projects[0]);
  fileBtn.click();
  for (let i = 0; i < 6; i++) await flush();
  assert(agent.filePanel.isOpen());
  assert(!agent.earth.isSplit());
  assert.equal(fileBtn.getAttribute('aria-pressed'), 'true');
  assert.equal(earthBtn.getAttribute('aria-pressed'), 'false');

  // Clicking 仅对话 closes file panel and restores 仅对话 active state.
  chatBtn.click();
  for (let i = 0; i < 4; i++) await flush();
  assert(!agent.filePanel.isOpen());
  assert.equal(fileBtn.getAttribute('aria-pressed'), 'false');
  assert.equal(chatBtn.getAttribute('aria-pressed'), 'true');

  // Stale response after account switch must not populate or reopen panel.
  deferredRead = true;
  const opening = agent.filePanel.openFile(agent.projects[0], 'demo.html', 'main');
  await flush();
  agent.identityEpoch++;
  agent.filePanel.reset();
  if (typeof deferredRead === 'function') deferredRead({ content: '<h1>stale</h1>', sha256: 'z', editable: true });
  await opening;
  assert(!agent.filePanel.isOpen());
  assert.equal(d.querySelector('.file-panel-html-frame'), null);

  // Unit checks on keeperFileOutputs extraction.
  const out = w.keeperFileOutputs;
  const applied = out.collectAppliedOutputFiles([
    { status: 'succeeded', tool: 'write_file', review: { kind: 'file', path: 'docs/report.md', rootId: 'main', newFile: true }, output: JSON.stringify({ applied: true }) },
    { status: 'succeeded', tool: 'apply_patch', review: { kind: 'file', path: 'docs/report.md', rootId: 'main', newFile: false }, output: JSON.stringify({ applied: true }) },
    { status: 'succeeded', tool: 'write_file', review: { kind: 'file', path: 'index.html', rootId: 'extra', workspaceDirectory: '附加目录', newFile: true }, output: JSON.stringify({ applied: true }) },
    { status: 'succeeded', tool: 'write_file', review: { kind: 'file', path: 'src/main.rs', rootId: 'main', newFile: false }, output: JSON.stringify({ applied: true }) },
    { status: 'succeeded', tool: 'write_file', review: { kind: 'file', path: 'undone.md', rootId: 'main', undoneAt: 123 }, output: JSON.stringify({ applied: true }) },
    { status: 'failed', tool: 'write_file', review: { kind: 'file', path: 'failed.html', rootId: 'main' }, output: JSON.stringify({ applied: false }) },
  ]);
  assert.deepEqual(
    Array.from(applied.map(item => `${item.rootId}:${item.path}`)),
    ['main:docs/report.md', 'extra:index.html']
  );

  // Mentioned paths only extracted from assistant text (not ls/find stdout), skips read_file paths, and rejects unsafe paths.
  assert.deepEqual(
    Array.from(out.extractMentionedCandidatePaths({ content: '查看 `report.html`' }, [])),
    []
  );
  const candidates = out.extractMentionedCandidatePaths(
    { content: '已生成 `out/summary.md`、[`可视化`](chart.html)、参考了 `README.md` 以及 ../secret.html 和 https://example.com/a.html' },
    [
      { status: 'succeeded', tool: 'read_file', arguments: { path: 'README.md' } },
      { status: 'succeeded', tool: 'run_command', output: '{"stdout":"README.md\\nTODO.md\\nold.md\\n"}' },
    ]
  );
  assert.deepEqual(Array.from(candidates), ['chart.html', 'out/summary.md']);
  const win = out.turnTimeWindow({ createdAt: 1700000020000 }, [], { createdAt: 1700000020000, updatedAt: 1700000030000 });
  assert.equal(out.isModifiedInTurn({ exists: true, isFile: true, modifiedAtMs: 1700000025000 }, win), true);
  assert.equal(out.isModifiedInTurn({ exists: true, isFile: true, modifiedAtMs: 1700000005000 }, win), false, 'old pre-existing files must be excluded');
  assert.equal(out.isModifiedInTurn({ exists: false, isFile: false }, win), false);

  dom.window.close();
}

async function runAgentOutputLinksIntegrationTest() {
  const html = fs.readFileSync(path.join(root, 'ui/index.html'), 'utf8')
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '');
  const dom = new JSDOM(html, { url: 'http://127.0.0.1:7801/', runScripts: 'outside-only' });
  const w = dom.window;
  const d = w.document;
  w.EventSource = class {
    constructor() {}
    addEventListener() {}
    close() {}
  };
  w.localStorage.setItem('keeper-agent-session:guest', 's1');
  w.uiConfirm = async () => true;
  w.uiPrompt = async () => null;
  w.URL.createObjectURL = () => 'blob:integration-img';
  w.URL.revokeObjectURL = () => {};
  const listeners = new Map();
  w.__KEEPER__ = {
    event: {
      listen(name, handler) {
        listeners.set(name, handler);
        return () => listeners.delete(name);
      },
    },
    core: {
      async invoke(command, args = {}) {
        if (command === 'get_login_status') return { loggedIn: false };
        if (command === 'agent_model_config') return { servers: [], activeId: '' };
        if (command === 'agent_mcp_list') return [];
        if (command === 'agent_running_sessions') return [];
        if (command === 'agent_project_roots') return [{ id: 'main', name: '主目录', directory: '/tmp/p1', primary: true }];
        if (command === 'agent_bootstrap') {
          return {
            accountKey: 'guest',
            projects: [{ id: 'p1', name: '演示项目', directory: '/tmp/p1' }],
            sessions: [{ id: 's1', projectId: 'p1', title: '生成报告' }],
            model: { servers: [], activeId: '' },
            tools: [],
            hosts: [],
          };
        }
        if (command === 'agent_session') {
          return sessionSnapshot;
        }
        if (command === 'agent_project_browse') {
          if (args.action === 'stat') {
            if (args.path === 'dashboard.html') return { exists: true, isFile: true, size: 220, modifiedAtMs: 1700000026000 };
            if (args.path === 'old-doc.md') return { exists: true, isFile: true, size: 90, modifiedAtMs: 1700000001000 };
            return { exists: false, isFile: false };
          }
          if (args.action === 'list') {
            return {
              entries: [
                { name: 'report.md', type: 'file', size: 120 },
                { name: 'dashboard.html', type: 'file', size: 220 },
                { name: 'old-doc.md', type: 'file', size: 90 },
              ],
            };
          }
          if (args.action === 'edit') {
            if (args.path === 'report.md') return { content: '# 最终报告\n\n内容正常', sha256: 'h1', editable: true };
            if (args.path === 'dashboard.html') return { content: '<!doctype html><html><body><h2>仪表盘</h2></body></html>', sha256: 'h2', editable: true };
          }
        }
        return {};
      },
    },
  };

  let sessionSnapshot = {
    sessionId: 's1',
    session: { id: 's1', projectId: 'p1', title: '生成报告' },
    modelPending: true,
    streamingMessageId: 'm2',
    model: { servers: [], activeId: '' },
    messages: [
      { id: 'm1', role: 'user', content: '生成报告与网页', createdAt: 1700000010000 },
      { id: 'm2', role: 'assistant', content: '已完成，详见 [报告](report.md) 与 `dashboard.html`（参考了旧文档 `old-doc.md` 以及不存在的 `ghost.html`）。', createdAt: 1700000020000, modelMetadata: { source: 'llm', model: 'demo' } },
    ],
    runs: [
      {
        id: 'r1',
        responseId: 'm2',
        tool: 'write_file',
        status: 'succeeded',
        review: { kind: 'file', path: 'report.md', rootId: 'main', newFile: true },
        output: JSON.stringify({ applied: true, path: 'report.md' }),
      },
      {
        id: 'r2',
        responseId: 'm2',
        tool: 'run_command',
        status: 'succeeded',
        review: { kind: 'command', command: 'python3 build.py' },
        output: JSON.stringify({ exitCode: 0, stdout: 'generated dashboard.html' }),
      },
    ],
    tasks: [{ responseId: 'm2', status: 'model', step: 2, createdAt: 1700000020000, updatedAt: 1700000025000 }],
  };

  for (const file of [
    'vendor/marked.js',
    'vendor/purify.min.js',
    'vendor/highlight.min.js',
    'vendor/katex/katex.min.js',
    'markdown.js',
    'earth-panel.js',
    'file-panel.js',
    'agent.js',
    'header-views.js',
  ]) {
    w.eval(fs.readFileSync(path.join(root, 'ui', file), 'utf8'));
  }

  for (let i = 0; i < 12; i++) await flush();
  // While streaming, output file links must NOT be appended yet.
  assert.equal(d.querySelectorAll('.agent-output-file-link').length, 0, 'output links wait until reply finishes');

  // Finish the reply and trigger model-finished event.
  sessionSnapshot = {
    ...sessionSnapshot,
    modelPending: false,
    streamingMessageId: null,
    tasks: [{ responseId: 'm2', status: 'complete', step: 2, createdAt: 1700000020000, updatedAt: 1700000030000 }],
  };
  listeners.get('agent-model-finished')?.({ payload: { sessionId: 's1', messageId: 'm2', status: 'complete' } });
  for (let i = 0; i < 16; i++) await flush();

  const links = [...d.querySelectorAll('.agent-output-file-link')];
  assert.deepEqual(
    links.map(a => a.dataset.filePath),
    ['report.md', 'dashboard.html'],
    'appends only files created/modified in this turn, omitting old-doc.md and non-existent ghost.html'
  );

  // Opening top-right "文件浏览" lists only this conversation's files (not old-doc.md).
  d.querySelector('.file-panel-toggle').click();
  for (let i = 0; i < 8; i++) await flush();
  assert.deepEqual(
    [...d.querySelectorAll('.file-panel-entry')].map(el => el.dataset.path),
    ['dashboard.html', 'report.md']
  );

  // Clicking appended HTML link opens right split file pane directly to HTML preview.
  links[1].click();
  for (let i = 0; i < 10; i++) await flush();
  assert(d.querySelector('.agent-content-workspace').classList.contains('has-file-panel'));
  const htmlFrame = d.querySelector('.file-panel-html-frame');
  assert(htmlFrame);
  assert(htmlFrame.srcdoc.includes('<h2>仪表盘</h2>'));
  assert.equal(d.querySelector('.file-panel-toggle').getAttribute('aria-pressed'), 'true');

  // Clicking inline markdown link in assistant reply opens report.md in right split pane.
  d.querySelector('.agent-message.assistant .agent-message-body a[href="report.md"]').click();
  for (let i = 0; i < 10; i++) await flush();
  assert.equal(d.querySelector('.file-panel-markdown h1').textContent, '最终报告');

  // Clean up intervals/timers before exiting.
  dom.window.close();
}

async function runStandaloneFileWindowTest() {
  const html = fs.readFileSync(path.join(root, 'ui/file-window.html'), 'utf8')
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '');
  const dom = new JSDOM(html, {
    url: 'http://127.0.0.1:7801/file-window.html?project=p1&account=guest&session=s1&scope=session&file=docs%2Freport.md',
    runScripts: 'outside-only',
  });
  const w = dom.window;
  const d = w.document;
  w.fetch = async (url, init) => {
    const command = String(url).replace(/^\/api\/invoke\//, '');
    const args = JSON.parse(init?.body || '{}');
    let result = {};
    if (command === 'agent_bootstrap') {
      result = { accountKey: 'guest', projects: [{ id: 'p1', name: '演示项目', directory: '/tmp/p1' }] };
    } else if (command === 'agent_project_roots') {
      result = [{ id: 'main', name: '主目录', directory: '/tmp/p1', primary: true }];
    } else if (command === 'agent_session') {
      result = {
        messages: [{ id: 'm2', role: 'assistant', content: 'done', createdAt: 1700000020000 }],
        runs: [{ id: 'r1', responseId: 'm2', tool: 'write_file', status: 'succeeded', review: { kind: 'file', path: 'docs/report.md', rootId: 'main' }, output: JSON.stringify({ applied: true }) }],
        tasks: [],
      };
    } else if (command === 'agent_project_browse' && args.action === 'edit') {
      result = { content: '# 独立窗口预览', sha256: 'abc', editable: true };
    }
    return { ok: true, json: async () => ({ ok: true, result }) };
  };
  for (const file of ['vendor/marked.js', 'vendor/purify.min.js', 'vendor/highlight.min.js', 'vendor/katex/katex.min.js', 'markdown.js', 'file-panel.js', 'file-window.js']) {
    w.eval(fs.readFileSync(path.join(root, 'ui', file), 'utf8'));
  }
  for (let i = 0; i < 16; i++) await flush();
  assert.equal(d.title, '演示项目 · 文件浏览');
  assert.equal(d.querySelector('#window-status').textContent, '');
  assert.equal(d.querySelector('.file-panel-markdown h1').textContent, '独立窗口预览');
  assert.equal(d.querySelector('.file-panel-close').hidden, true);
  assert.equal(d.querySelectorAll('.file-panel-entry').length, 1);
  dom.window.close();
}

(async () => {
  await runPanelTests();
  await runAgentOutputLinksIntegrationTest();
  await runStandaloneFileWindowTest();
  console.log('PASS: right-pane controls (Earth/File/Maximize/NewWindow), standalone file window, and post-reply output file links');
  process.exit(0);
})().catch(error => {
  console.error(error);
  process.exit(1);
});
