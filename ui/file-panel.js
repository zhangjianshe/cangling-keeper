(() => {
  'use strict';

  const IMAGE_RE = /\.(svg|jpe?g|png|gif|webp|bmp|avif)$/i;
  const MARKDOWN_RE = /\.(md|markdown|mdx)$/i;
  const HTML_RE = /\.(html?|xhtml)$/i;
  const OUTPUT_FILE_RE = /\.(md|markdown|mdx|html?|xhtml|svg|png|jpe?g|gif|webp|bmp|avif|txt|csv)$/i;
  const DISCOVERABLE_FILE_RE = /\.(md|markdown|mdx|html?|xhtml|svg|png|jpe?g|gif|webp|bmp|avif)$/i;

  function formatFileSize(value) {
    const bytes = Number(value);
    if (!Number.isFinite(bytes) || bytes < 0) return '—';
    const units = ['B', 'KB', 'MB', 'GB', 'TB'];
    let size = bytes;
    let index = 0;
    while (size >= 1024 && index < units.length - 1) {
      size /= 1024;
      index++;
    }
    return `${Number(size.toFixed(index ? 2 : 0))} ${units[index]}`;
  }

  function normalizeRelativePath(raw) {
    if (typeof raw !== 'string') return null;
    let value = raw.trim().replace(/^['"`<(]+|['"`>),.;:!?]+$/g, '');
    if (!value || value.length > 320 || /[\x00-\x1f\\]/.test(value)) return null;
    if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(value) || value.startsWith('/') || value.startsWith('~')) return null;
    value = value.replace(/^(?:\.\/)+/, '').replace(/\/+$/, '');
    if (!value) return null;
    const parts = value.split('/');
    if (parts.some(part => !part || part === '.' || part === '..')) return null;
    return parts.join('/');
  }

  function resolveRelativePath(baseFile, href) {
    if (typeof href !== 'string') return null;
    const clean = href.split('#')[0].split('?')[0].trim();
    if (!clean || /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(clean) || clean.startsWith('/') || clean.startsWith('//')) return null;
    const baseParts = baseFile && baseFile.includes('/') ? baseFile.split('/').slice(0, -1) : [];
    const merged = [...baseParts];
    for (const seg of clean.split('/')) {
      if (!seg || seg === '.') continue;
      if (seg === '..') {
        if (!merged.length) return null;
        merged.pop();
      } else {
        merged.push(seg);
      }
    }
    return normalizeRelativePath(merged.join('/'));
  }

  function fileBadge(path) {
    const lower = String(path || '').toLowerCase();
    if (MARKDOWN_RE.test(lower)) return { label: 'MD', kind: 'markdown' };
    if (HTML_RE.test(lower)) return { label: 'HTML', kind: 'html' };
    if (/\.svg$/i.test(lower)) return { label: 'SVG', kind: 'image' };
    if (IMAGE_RE.test(lower)) return { label: '图片', kind: 'image' };
    if (/\.csv$/i.test(lower)) return { label: 'CSV', kind: 'data' };
    if (/\.txt$/i.test(lower)) return { label: 'TXT', kind: 'text' };
    const ext = lower.includes('.') ? lower.split('.').pop().slice(0, 6).toUpperCase() : '文件';
    return { label: ext, kind: 'text' };
  }

  function isOutputFilePath(path) {
    const normalized = normalizeRelativePath(path);
    if (!normalized) return false;
    if (/^keeper-test-[0-9a-f-]+-(stdout|stderr)\.log$/i.test(normalized)) return false;
    return OUTPUT_FILE_RE.test(normalized);
  }

  function extractMentionedCandidatePaths(entry, runs) {
    const hasGenerator = (runs || []).some(run =>
      run.status === 'succeeded' && (run.tool === 'run_command' || String(run.tool || '').startsWith('mcp_'))
    );
    if (!hasGenerator) return [];
    const readOnlyPaths = new Set();
    for (const run of runs || []) {
      let args = run.arguments || {};
      if (typeof args === 'string') {
        try { args = JSON.parse(args); } catch { args = {}; }
      }
      if (run.tool === 'read_file' && args?.path) {
        const p = normalizeRelativePath(args.path);
        if (p) readOnlyPaths.add(p);
      } else if (run.tool === 'read_files' && Array.isArray(args?.files)) {
        for (const f of args.files) {
          const p = normalizeRelativePath(f?.path);
          if (p) readOnlyPaths.add(p);
        }
      }
    }
    const source = String(entry?.content || '');
    const found = new Set();
    const linkRe = /\[[^\]]{1,120}\]\(([^)\s]{1,260})\)/g;
    const codeRe = /`([^`\n]{1,260})`/g;
    const tokenRe = /(?:^|[\s（(【\[：:，,、"'`])((?:\.\/)?(?:[\p{L}\p{N}_.-]+\/)*[\p{L}\p{N}_.-]+\.(?:md|markdown|mdx|html?|xhtml|svg|png|jpe?g|gif|webp|bmp|avif))(?=$|[\s）)】\]：:，,、。"'`])/giu;
    const tryAdd = raw => {
      const normalized = normalizeRelativePath(raw);
      if (!normalized || !DISCOVERABLE_FILE_RE.test(normalized)) return;
      if (readOnlyPaths.has(normalized)) return;
      if (normalized.startsWith('.git/') || normalized.startsWith('node_modules/') || normalized.startsWith('target/')) return;
      found.add(normalized);
    };
    let match;
    while ((match = linkRe.exec(source))) tryAdd(match[1].split('#')[0].split('?')[0]);
    while ((match = codeRe.exec(source))) tryAdd(match[1]);
    while ((match = tokenRe.exec(source))) tryAdd(match[1]);
    return Array.from(found).slice(0, 12);
  }

  function turnTimeWindow(entry, runs, task) {
    const starts = [];
    const ends = [];
    const pushNum = (arr, value) => {
      const n = Number(value);
      if (Number.isFinite(n) && n > 0) arr.push(n);
    };
    pushNum(starts, task?.createdAt);
    pushNum(ends, task?.updatedAt);
    for (const run of runs || []) {
      pushNum(starts, run.createdAt);
      pushNum(ends, run.updatedAt || run.createdAt);
    }
    pushNum(starts, entry?.displayCreatedAt || entry?.createdAt);
    pushNum(ends, entry?.displayCreatedAt || entry?.createdAt);
    if (!starts.length || !ends.length) return null;
    const start = Math.min(...starts);
    const end = Math.max(start, ...ends);
    return { start, end };
  }

  function isModifiedInTurn(stat, window) {
    if (!stat || stat.exists !== true || stat.isFile !== true || !window) return false;
    const mtime = Number(stat.modifiedAtMs);
    if (!Number.isFinite(mtime) || mtime <= 0) return false;
    return mtime >= window.start - 2000 && mtime <= window.end + 5000;
  }

  function collectAppliedOutputFiles(runs) {
    const map = new Map();
    for (const run of runs || []) {
      if (run.status !== 'succeeded' || run.review?.kind !== 'file' || run.review?.undoneAt) continue;
      let parsed = {};
      try {
        parsed = JSON.parse(run.output || '{}');
      } catch {}
      if (parsed?.applied !== true) continue;
      const normalized = normalizeRelativePath(run.review.path);
      if (!normalized || !isOutputFilePath(normalized)) continue;
      const rootId = run.review.rootId || 'main';
      const key = `${rootId}:${normalized}`;
      map.set(key, {
        path: normalized,
        rootId,
        workspaceDirectory: run.review.workspaceDirectory || '',
        created: !!run.review.newFile,
        verified: true,
      });
    }
    return Array.from(map.values());
  }

  window.keeperFileOutputs = {
    normalizeRelativePath,
    resolveRelativePath,
    fileBadge,
    isOutputFilePath,
    collectAppliedOutputFiles,
    extractMentionedCandidatePaths,
    turnTimeWindow,
    isModifiedInTurn,
  };

  window.createKeeperFilePanel = ({ agent, invoke, showConversation }) => {
    const node = (tag, cls, text) => {
      const el = document.createElement(tag);
      if (cls) el.className = cls;
      if (text !== undefined) el.textContent = text;
      return el;
    };
    const svgIcon = (path, viewBox = '0 0 24 24') => {
      const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      svg.setAttribute('viewBox', viewBox);
      svg.setAttribute('fill', 'none');
      svg.setAttribute('stroke', 'currentColor');
      svg.setAttribute('stroke-width', '1.7');
      svg.setAttribute('stroke-linecap', 'round');
      svg.setAttribute('stroke-linejoin', 'round');
      svg.setAttribute('aria-hidden', 'true');
      const shape = document.createElementNS(svg.namespaceURI, 'path');
      shape.setAttribute('d', path);
      svg.append(shape);
      return svg;
    };
    const iconButton = (label, path, extraClass = '') => {
      const btn = node('button', 'btn file-panel-icon-btn' + (extraClass ? ' ' + extraClass : ''));
      btn.type = 'button';
      btn.title = label;
      btn.setAttribute('aria-label', label);
      btn.append(svgIcon(path));
      return btn;
    };

    const main = document.querySelector('#agent-main');
    const detached = !!agent.detachedFileWindow;
    if (!main || agent.detachedEarth) return null;

    let workspace = main.querySelector('.agent-content-workspace');
    let chatColumn = workspace?.querySelector('.agent-chat-column');
    if (!detached && !workspace) {
      workspace = node('div', 'agent-content-workspace');
      chatColumn = node('div', 'agent-chat-column');
      for (const child of [...main.children]) {
        if (!child.classList.contains('agent-header') && !child.classList.contains('keeper-project-browser')) {
          chatColumn.append(child);
        }
      }
      workspace.append(chatColumn);
      main.append(workspace);
    }

    const panel = node('section', 'keeper-file-panel hidden');
    panel.setAttribute('aria-label', '文件浏览');

    const bar = node('header', 'file-panel-bar');
    const toggleTreeBtn = iconButton('显示/隐藏目录', 'M3 4h18v16H3ZM9 4v16');
    toggleTreeBtn.setAttribute('aria-pressed', 'true');
    const rootSelect = node('select', 'file-panel-root-select');
    rootSelect.setAttribute('aria-label', '工作目录');
    rootSelect.hidden = true;
    const pathNav = node('nav', 'file-panel-path');
    pathNav.setAttribute('aria-label', '当前文件路径');
    const modeGroup = node('div', 'file-panel-modes');
    modeGroup.setAttribute('role', 'group');
    modeGroup.setAttribute('aria-label', '显示模式');
    modeGroup.hidden = true;
    const previewModeBtn = node('button', 'btn', '预览');
    previewModeBtn.type = 'button';
    previewModeBtn.dataset.mode = 'preview';
    const sourceModeBtn = node('button', 'btn', '源码');
    sourceModeBtn.type = 'button';
    sourceModeBtn.dataset.mode = 'source';
    modeGroup.append(previewModeBtn, sourceModeBtn);

    const refreshBtn = iconButton('刷新', 'M20 7v5h-5M4 17v-5h5M6.1 6.1A8 8 0 0 1 20 12M4 12a8 8 0 0 0 13.9 5.9');
    const editExternalBtn = iconButton('在项目数据中打开', 'M12 20h9M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z');
    editExternalBtn.hidden = true;
    const closeBtn = iconButton('关闭文件窗口', 'M18 6 6 18M6 6l12 12', 'file-panel-close');
    if (detached) closeBtn.hidden = true;

    bar.append(toggleTreeBtn, rootSelect, pathNav, modeGroup, refreshBtn, editExternalBtn, closeBtn);

    const statusLine = node('div', 'file-panel-status');
    statusLine.setAttribute('role', 'status');
    statusLine.hidden = true;

    const body = node('div', 'file-panel-body');
    const listPane = node('aside', 'file-panel-list');
    listPane.setAttribute('aria-label', '文件列表');
    const listTabs = node('div', 'file-panel-list-tabs');
    listTabs.setAttribute('role', 'tablist');
    listTabs.setAttribute('aria-label', '文件范围');
    const sessionTabBtn = node('button', 'file-panel-list-tab', '本次对话');
    sessionTabBtn.type = 'button';
    sessionTabBtn.setAttribute('role', 'tab');
    sessionTabBtn.dataset.scope = 'session';
    const projectTabBtn = node('button', 'file-panel-list-tab', '项目目录');
    projectTabBtn.type = 'button';
    projectTabBtn.setAttribute('role', 'tab');
    projectTabBtn.dataset.scope = 'project';
    listTabs.append(sessionTabBtn, projectTabBtn);

    const listHeader = node('div', 'file-panel-list-header');
    const upBtn = iconButton('上级目录', 'm6 10 6-6 6 6M12 4v16');
    upBtn.disabled = true;
    const listDirLabel = node('span', 'file-panel-list-dir', '根目录');
    listHeader.append(upBtn, listDirLabel);
    const listEntries = node('div', 'file-panel-entries');
    listPane.append(listTabs, listHeader, listEntries);

    const viewer = node('div', 'file-panel-viewer');
    const emptyHint = node('div', 'file-panel-empty');
    emptyHint.append(
      node('strong', '', '本次对话文件'),
      node('p', '', '左侧列出本次对话输出的文件，点击即可预览 Markdown、HTML、图片与文本；也可切换到“项目目录”浏览全部项目文件。')
    );
    const markdownView = node('article', 'file-panel-markdown agent-markdown');
    markdownView.hidden = true;
    const htmlWrap = node('div', 'file-panel-html-wrap');
    htmlWrap.hidden = true;
    const imageView = node('div', 'file-panel-image');
    imageView.hidden = true;
    const imageEl = document.createElement('img');
    imageView.append(imageEl);
    const sourceWrap = node('div', 'file-panel-source-wrap');
    sourceWrap.hidden = true;
    const sourcePre = node('pre', 'file-panel-source');
    const sourceCode = document.createElement('code');
    sourcePre.append(sourceCode);
    sourceWrap.append(sourcePre);

    viewer.append(emptyHint, markdownView, htmlWrap, imageView, sourceWrap);
    body.append(listPane, viewer);
    panel.append(bar, statusLine, body);
    if (workspace) workspace.append(panel);
    else main.after(panel);

    let project = null;
    let rootId = 'main';
    let availableRoots = [];
    let currentDir = '.';
    let currentFile = null;
    let currentFileRoot = null;
    let currentFileProject = null;
    let currentContent = null;
    let viewMode = 'preview';
    let listScope = 'session';
    let sessionFiles = [];
    let showList = true;
    let fullMode = false;
    let sequence = 0;
    let epoch = 0;
    let imageUrl = null;
    let loadingTimer = null;
    let headerButton = null;
    let earthButton = null;
    let fullButton = null;
    let popoutButton = null;

    const isOpen = () => !panel.classList.contains('hidden');
    const isFull = () => isOpen() && fullMode;
    const isEarthOpen = () => {
      const earthEl = main.querySelector('.keeper-earth');
      return !!earthEl && !earthEl.classList.contains('hidden');
    };
    const isEarthFull = () => isEarthOpen() && !agent.earth?.isSplit?.();
    const isLive = seq => seq === sequence && epoch === (agent.identityEpoch || 0) && isOpen();

    function clearLoadingTimer() {
      if (loadingTimer) {
        clearTimeout(loadingTimer);
        loadingTimer = null;
      }
    }

    function setStatus(message = '') {
      clearLoadingTimer();
      statusLine.textContent = message;
      statusLine.hidden = !message;
    }

    function clearImage() {
      imageEl.onload = imageEl.onerror = null;
      imageEl.removeAttribute('src');
      imageView.hidden = true;
      if (imageUrl) {
        URL.revokeObjectURL(imageUrl);
        imageUrl = null;
      }
    }

    function clearHtml() {
      htmlWrap.replaceChildren();
      htmlWrap.hidden = true;
    }

    function clearViewer() {
      clearImage();
      clearHtml();
      markdownView.replaceChildren();
      delete markdownView._source;
      delete markdownView._markdown;
      markdownView.hidden = true;
      sourceCode.textContent = '';
      sourceCode.className = '';
      sourceWrap.hidden = true;
      modeGroup.hidden = true;
      editExternalBtn.hidden = true;
      emptyHint.hidden = false;
      currentFile = null;
      currentFileRoot = null;
      currentFileProject = null;
      currentContent = null;
    }

    function syncListVisibility() {
      listPane.hidden = !showList;
      panel.classList.toggle('list-collapsed', !showList);
      toggleTreeBtn.setAttribute('aria-pressed', String(showList));
    }

    function syncScopeTabs() {
      const isSession = listScope === 'session';
      sessionTabBtn.setAttribute('aria-selected', String(isSession));
      projectTabBtn.setAttribute('aria-selected', String(!isSession));
      sessionTabBtn.classList.toggle('active', isSession);
      projectTabBtn.classList.toggle('active', !isSession);
      listHeader.hidden = isSession;
      rootSelect.hidden = isSession || availableRoots.length < 2;
    }

    function renderSessionFileList() {
      listEntries.replaceChildren();
      if (!sessionFiles.length) {
        const empty = node('div', 'file-panel-session-empty');
        empty.append(node('p', 'file-panel-list-empty', '本次对话暂无输出文件'));
        const browseProjectBtn = node('button', 'btn file-panel-switch-project', '浏览项目目录');
        browseProjectBtn.type = 'button';
        browseProjectBtn.onclick = () => switchListScope('project');
        empty.append(browseProjectBtn);
        listEntries.append(empty);
        return;
      }
      for (const item of sessionFiles) {
        const itemRoot = item.rootId || 'main';
        const displayPath = (item.workspaceDirectory ? item.workspaceDirectory + '/' : '') + item.path;
        const badge = fileBadge(item.path);
        const btn = node('button', 'file-panel-entry file-panel-session-entry');
        btn.type = 'button';
        btn.dataset.path = item.path;
        btn.dataset.rootId = itemRoot;
        btn.classList.toggle('active', currentFile === item.path && rootId === itemRoot);
        btn.title = displayPath;
        btn.append(
          node('span', 'agent-output-file-badge is-' + badge.kind, badge.label),
          node('span', 'file-panel-entry-name', displayPath)
        );
        btn.onclick = () => {
          rootId = itemRoot;
          if (availableRoots.some(r => r.id === rootId)) rootSelect.value = rootId;
          loadFile(item.path);
        };
        listEntries.append(btn);
      }
    }

    function switchListScope(nextScope) {
      listScope = nextScope === 'project' ? 'project' : 'session';
      syncScopeTabs();
      if (listScope === 'session') {
        renderSessionFileList();
      } else if (project) {
        loadDirectory(currentDir || '.', !!currentFile);
      }
    }

    function setSessionFiles(files) {
      sessionFiles = Array.isArray(files) ? files : [];
      if (isOpen() && listScope === 'session') {
        renderSessionFileList();
      }
    }

    function syncHeaderButtons() {
      const fileOpen = isOpen();
      const earthOpen = isEarthOpen();
      const rightKind = earthOpen ? 'earth' : fileOpen ? 'file' : null;
      const maximized = earthOpen ? isEarthFull() : fileOpen ? fullMode : false;

      if (earthButton) {
        earthButton.setAttribute('aria-pressed', String(earthOpen));
        earthButton.title = earthOpen ? (isEarthFull() ? '退出全屏并分屏显示地球' : '关闭三维地球') : '右侧打开三维地球';
      }
      if (headerButton) {
        headerButton.setAttribute('aria-pressed', String(fileOpen));
        headerButton.title = fileOpen ? (fullMode ? '退出全屏并分屏显示文件' : '关闭文件浏览') : '右侧打开文件浏览';
      }
      if (fullButton) {
        fullButton.disabled = !rightKind;
        fullButton.setAttribute('aria-pressed', String(maximized));
        const label = rightKind === 'earth'
          ? (maximized ? '还原地球分屏' : '最大化三维地球')
          : rightKind === 'file'
            ? (maximized ? '还原文件分屏' : '最大化文件浏览')
            : '最大化右侧窗口（请先打开地球或文件浏览）';
        fullButton.title = label;
      }
      if (popoutButton) {
        popoutButton.disabled = !rightKind;
        popoutButton.setAttribute('aria-pressed', 'false');
        popoutButton.title = rightKind === 'earth'
          ? '在新窗口打开三维地球'
          : rightKind === 'file'
            ? '在新窗口打开文件浏览'
            : '在新窗口打开右侧内容（请先打开地球或文件浏览）';
      }
      const chatBtn = main.querySelector('.earth-mode-option[aria-label="仅对话"]');
      if (chatBtn) {
        const projectView = main.classList.contains('project-content-view');
        chatBtn.setAttribute('aria-pressed', String(!fileOpen && !earthOpen && !projectView));
      }
    }

    function renderPathBar() {
      pathNav.replaceChildren();
      const target = currentFile || currentDir;
      const rootLabel = availableRoots.find(r => r.id === rootId)?.name || '根目录';
      const rootCrumb = node('button', 'file-panel-crumb', rootLabel);
      rootCrumb.type = 'button';
      rootCrumb.onclick = () => {
        showList = true;
        listScope = 'project';
        syncScopeTabs();
        syncListVisibility();
        loadDirectory('.');
      };
      pathNav.append(rootCrumb);
      if (target && target !== '.') {
        const parts = target.split('/');
        parts.forEach((part, idx) => {
          const sep = node('span', 'file-panel-crumb-sep', '/');
          sep.setAttribute('aria-hidden', 'true');
          pathNav.append(sep);
          const partial = parts.slice(0, idx + 1).join('/');
          const isLeafFile = !!currentFile && idx === parts.length - 1;
          if (isLeafFile) {
            const label = node('span', 'file-panel-crumb-current', part);
            label.title = target;
            pathNav.append(label);
          } else {
            const btn = node('button', 'file-panel-crumb', part);
            btn.type = 'button';
            btn.onclick = () => {
              showList = true;
              listScope = 'project';
              syncScopeTabs();
              syncListVisibility();
              loadDirectory(partial);
            };
            pathNav.append(btn);
          }
        });
      }
    }

    function highlightSource(text, filePath) {
      sourceCode.className = '';
      const ext = filePath && filePath.includes('.') ? filePath.split('.').pop().toLowerCase() : '';
      const langMap = {
        md: 'markdown', markdown: 'markdown', mdx: 'markdown',
        html: 'xml', htm: 'xml', xhtml: 'xml', xml: 'xml', svg: 'xml',
        js: 'javascript', mjs: 'javascript', cjs: 'javascript', jsx: 'javascript',
        ts: 'typescript', tsx: 'typescript', json: 'json', css: 'css',
        py: 'python', rs: 'rust', sh: 'bash', bash: 'bash',
        yml: 'yaml', yaml: 'yaml', sql: 'sql', java: 'java', c: 'c', cpp: 'cpp',
      };
      const lang = langMap[ext];
      if (window.hljs && window.DOMPurify && lang && text.length <= 80000 && window.hljs.getLanguage(lang)) {
        try {
          const rendered = window.hljs.highlight(text, { language: lang, ignoreIllegals: true });
          sourceCode.innerHTML = window.DOMPurify.sanitize(rendered.value, {
            ALLOWED_TAGS: ['span'],
            ALLOWED_ATTR: ['class'],
            ALLOW_DATA_ATTR: false,
            ALLOW_ARIA_ATTR: false,
          });
          sourceCode.classList.add('hljs');
          return;
        } catch {}
      }
      sourceCode.textContent = text;
    }

    function renderFileContent() {
      if (!currentFile) return;
      const isMd = MARKDOWN_RE.test(currentFile);
      const isHtml = HTML_RE.test(currentFile);
      const isImg = IMAGE_RE.test(currentFile);
      emptyHint.hidden = true;
      editExternalBtn.hidden = detached;

      if (isImg) {
        modeGroup.hidden = true;
        markdownView.hidden = true;
        clearHtml();
        sourceWrap.hidden = true;
        imageView.hidden = false;
        return;
      }

      modeGroup.hidden = !(isMd || isHtml);
      const effectiveMode = (isMd || isHtml) ? viewMode : 'source';
      previewModeBtn.setAttribute('aria-pressed', String(effectiveMode === 'preview'));
      sourceModeBtn.setAttribute('aria-pressed', String(effectiveMode === 'source'));

      clearImage();
      if (isMd && effectiveMode === 'preview') {
        clearHtml();
        sourceWrap.hidden = true;
        markdownView.hidden = false;
        const pid = project?.id;
        const activeRoot = rootId;
        const seq = sequence;
        const currentEpoch = epoch;
        const svgLoader = pid
          ? async relPath => {
              const data = await invoke('agent_project_browse', { projectId: pid, rootId: activeRoot, path: relPath, action: 'image' });
              if (!isLive(seq) || currentEpoch !== (agent.identityEpoch || 0)) throw new Error('视图已切换');
              return data;
            }
          : null;
        if (window.keeperMarkdown) {
          window.keeperMarkdown.render(markdownView, currentContent || '', true, svgLoader);
        } else {
          markdownView.textContent = currentContent || '';
        }
      } else if (isHtml && effectiveMode === 'preview') {
        markdownView.hidden = true;
        sourceWrap.hidden = true;
        htmlWrap.hidden = false;
        // Reuse the existing sandboxed iframe when switching HTML files to avoid teardown flash.
        let frame = htmlWrap.querySelector('.file-panel-html-frame');
        if (!frame) {
          frame = document.createElement('iframe');
          frame.className = 'file-panel-html-frame';
          frame.setAttribute('sandbox', 'allow-scripts');
          frame.setAttribute('referrerpolicy', 'no-referrer');
          htmlWrap.replaceChildren(frame);
        }
        frame.title = currentFile + ' · HTML 预览';
        frame.srcdoc = currentContent || '';
      } else {
        markdownView.hidden = true;
        clearHtml();
        sourceWrap.hidden = false;
        highlightSource(currentContent || '', currentFile);
      }
    }

    markdownView.addEventListener('click', event => {
      const link = event.target.closest?.('a[href]');
      if (!link || !project) return;
      const rawHref = link.getAttribute('href') || '';
      const resolved = resolveRelativePath(currentFile, rawHref);
      if (resolved) {
        event.preventDefault();
        loadFile(resolved);
      }
    });

    async function updateRoots(seq) {
      if (!project) return false;
      const selected = project;
      try {
        const roots = await invoke('agent_project_roots', { projectId: selected.id });
        if (!isLive(seq) || project !== selected) return false;
        availableRoots = Array.isArray(roots) ? roots : [];
        rootSelect.replaceChildren();
        for (const r of availableRoots) {
          const opt = node('option', '', r.name);
          opt.value = r.id;
          opt.title = r.directory;
          rootSelect.append(opt);
        }
        if (!availableRoots.some(r => r.id === rootId)) rootId = 'main';
        rootSelect.value = rootId;
        rootSelect.hidden = listScope === 'session' || availableRoots.length < 2;
        return true;
      } catch {
        availableRoots = [];
        rootSelect.hidden = true;
        return isLive(seq);
      }
    }

    async function loadDirectory(targetDir, preserveFile = false) {
      if (!project) return;
      const seq = preserveFile ? sequence : ++sequence;
      const selected = project;
      const activeRoot = rootId;
      currentDir = targetDir || '.';
      if (!preserveFile) clearViewer();
      upBtn.disabled = currentDir === '.';
      listDirLabel.textContent = currentDir === '.' ? '根目录' : currentDir.split('/').pop();
      listDirLabel.title = currentDir;
      renderPathBar();
      if (!listEntries.childElementCount) {
        listEntries.replaceChildren(node('p', 'file-panel-list-empty', '正在读取目录…'));
      }
      try {
        const data = await invoke('agent_project_browse', {
          projectId: selected.id,
          rootId: activeRoot,
          path: currentDir,
          action: 'list',
        });
        if (!isLive(seq) || project !== selected || rootId !== activeRoot) return;
        listEntries.replaceChildren();
        const entries = Array.isArray(data?.entries) ? data.entries : [];
        if (!entries.length) {
          listEntries.append(node('p', 'file-panel-list-empty', '此目录为空'));
          return;
        }
        for (const entry of entries) {
          const childPath = currentDir === '.' ? entry.name : `${currentDir}/${entry.name}`;
          const btn = node('button', 'file-panel-entry' + (entry.type === 'directory' ? ' is-dir' : ''));
          btn.type = 'button';
          btn.dataset.path = childPath;
          btn.classList.toggle('active', currentFile === childPath);
          const iconPath = entry.type === 'directory'
            ? 'M3 7V5a1 1 0 0 1 1-1h5l2 3h9a1 1 0 0 1 1 1v11a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V7h18'
            : 'M14 2H5a1 1 0 0 0-1 1v18a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1V8l-6-6v6h6';
          btn.append(
            svgIcon(iconPath),
            node('span', 'file-panel-entry-name', entry.name),
            node('small', 'file-panel-entry-meta', entry.type === 'directory' ? '目录' : formatFileSize(entry.size))
          );
          btn.title = childPath;
          btn.onclick = () => {
            if (entry.type === 'directory') loadDirectory(childPath);
            else loadFile(childPath);
          };
          listEntries.append(btn);
        }
        if (data?.truncated) {
          listEntries.append(node('p', 'file-panel-list-empty', `仅显示前 ${entries.length} 项`));
        }
      } catch (error) {
        if (isLive(seq)) {
          listEntries.replaceChildren(node('p', 'file-panel-list-empty', String(error)));
        }
      }
    }

    async function loadFile(targetPath, { force = false } = {}) {
      if (!project) return;
      const normalized = normalizeRelativePath(targetPath);
      if (!normalized) {
        setStatus('无效的文件路径');
        return;
      }
      if (!force && currentFile === normalized && currentFileRoot === rootId && currentFileProject === project.id && (currentContent !== null || imageUrl)) {
        listEntries.querySelectorAll('.file-panel-entry').forEach(btn => {
          const btnRoot = btn.dataset.rootId || rootId;
          btn.classList.toggle('active', btn.dataset.path === normalized && btnRoot === rootId);
        });
        return;
      }
      const seq = ++sequence;
      const selected = project;
      const activeRoot = rootId;
      // Keep previous preview visible while loading to prevent layout shift and blank-screen flash.
      clearLoadingTimer();
      loadingTimer = setTimeout(() => {
        if (isLive(seq)) {
          statusLine.textContent = '正在加载 ' + normalized + '…';
          statusLine.hidden = false;
        }
      }, 220);
      listEntries.querySelectorAll('.file-panel-entry').forEach(btn => {
        const btnRoot = btn.dataset.rootId || activeRoot;
        btn.classList.toggle('active', btn.dataset.path === normalized && btnRoot === activeRoot);
      });

      const parentDir = normalized.includes('/') ? normalized.slice(0, normalized.lastIndexOf('/')) : '.';
      try {
        if (IMAGE_RE.test(normalized)) {
          const data = await invoke('agent_project_browse', {
            projectId: selected.id,
            rootId: activeRoot,
            path: normalized,
            action: 'image',
          });
          if (!isLive(seq) || project !== selected || rootId !== activeRoot) return;
          clearLoadingTimer();
          const raw = Uint8Array.from(atob(data.data), c => c.charCodeAt(0));
          const nextUrl = URL.createObjectURL(new Blob([raw], { type: data.mimeType }));
          const previousUrl = imageUrl;
          imageUrl = nextUrl;
          currentDir = parentDir;
          currentFile = normalized;
          currentFileRoot = activeRoot;
          currentFileProject = selected.id;
          currentContent = null;
          viewMode = 'preview';
          imageEl.alt = normalized;
          imageEl.title = `${normalized} · ${formatFileSize(data.size)}`;
          imageEl.onload = () => {
            if (isLive(seq)) imageEl.title = `${normalized} · ${imageEl.naturalWidth} × ${imageEl.naturalHeight} · ${formatFileSize(data.size)}`;
          };
          imageEl.onerror = () => {
            if (isLive(seq)) setStatus('图片无法显示，文件可能损坏或格式不受支持。');
          };
          imageEl.src = nextUrl;
          if (previousUrl) URL.revokeObjectURL(previousUrl);
          setStatus('');
          renderPathBar();
          renderFileContent();
          return;
        }

        const data = await invoke('agent_project_browse', {
          projectId: selected.id,
          rootId: activeRoot,
          path: normalized,
          action: 'edit',
        });
        if (!isLive(seq) || project !== selected || rootId !== activeRoot) return;
        clearLoadingTimer();
        currentDir = parentDir;
        currentFile = normalized;
        currentFileRoot = activeRoot;
        currentFileProject = selected.id;
        currentContent = typeof data?.content === 'string' ? data.content : '';
        viewMode = (MARKDOWN_RE.test(normalized) || HTML_RE.test(normalized)) ? 'preview' : 'source';
        setStatus('');
        renderPathBar();
        renderFileContent();
        markdownView.scrollTop = 0;
        sourceWrap.scrollTop = 0;
      } catch (error) {
        if (isLive(seq)) {
          clearViewer();
          setStatus('无法打开文件：' + String(error));
        }
      }
    }

    function setFull(value) {
      if (detached || !isOpen()) return;
      fullMode = !!value;
      if (chatColumn) chatColumn.hidden = fullMode;
      workspace?.classList.toggle('file-panel-full', fullMode);
      panel.classList.toggle('file-panel-full', fullMode);
      syncHeaderButtons();
    }

    function openInNewWindow() {
      if (!project) return;
      const url = new URL('/file-window.html', location.origin);
      url.searchParams.set('project', project.id);
      url.searchParams.set('account', agent.ownerKey || 'guest');
      if (agent.selected) url.searchParams.set('session', agent.selected);
      url.searchParams.set('scope', listScope);
      if (rootId && rootId !== 'main') url.searchParams.set('root', rootId);
      if (currentFile) url.searchParams.set('file', currentFile);
      else if (currentDir && currentDir !== '.') url.searchParams.set('dir', currentDir);
      window.open(url.href, '_blank', 'noopener');
      hide();
      showConversation?.();
    }

    function hide() {
      sequence++;
      fullMode = false;
      clearViewer();
      setStatus('');
      panel.classList.add('hidden');
      panel.classList.remove('file-panel-full');
      main.classList.remove('file-chat-split');
      workspace?.classList.remove('has-file-panel', 'file-panel-full');
      if (chatColumn && !isEarthFull()) chatColumn.hidden = false;
      project = null;
      syncHeaderButtons();
    }

    function reset() {
      hide();
      rootId = 'main';
      availableRoots = [];
      currentDir = '.';
      listScope = 'session';
      sessionFiles = [];
      listEntries.replaceChildren();
    }

    async function open(targetProject, options = {}) {
      if (!targetProject) return;
      agent.earth?.hide();
      agent.projectBrowser?.hide();
      agent.profiles?.hide();
      showConversation?.(true);
      const seq = ++sequence;
      epoch = agent.identityEpoch || 0;
      const projectChanged = project?.id !== targetProject.id;
      project = targetProject;
      rootId = options.rootId || (projectChanged ? 'main' : rootId);
      listScope = options.scope || 'session';
      showList = options.showList !== undefined ? !!options.showList : !options.path;
      fullMode = !!options.full && !detached;
      syncScopeTabs();
      syncListVisibility();

      if (detached) main.classList.add('hidden');
      else main.classList.remove('hidden');
      main.classList.add('file-chat-split');
      workspace?.classList.add('has-file-panel');
      workspace?.classList.toggle('file-panel-full', fullMode);
      panel.classList.toggle('file-panel-full', fullMode);
      if (chatColumn) chatColumn.hidden = fullMode;
      panel.classList.remove('hidden');
      panel.setAttribute('aria-label', `${targetProject.name} · 文件浏览`);
      syncHeaderButtons();

      if (!await updateRoots(seq)) return;
      syncScopeTabs();
      if (options.path) {
        const normalized = normalizeRelativePath(options.path);
        const parentDir = normalized && normalized.includes('/') ? normalized.slice(0, normalized.lastIndexOf('/')) : '.';
        await loadFile(options.path, { force: projectChanged || options.rootId !== rootId });
        if (epoch === (agent.identityEpoch || 0) && isOpen() && project === targetProject && currentFile === normalized) {
          if (listScope === 'session') renderSessionFileList();
          else await loadDirectory(parentDir, true);
        }
      } else if (listScope === 'session') {
        if (projectChanged) clearViewer();
        renderPathBar();
        renderSessionFileList();
      } else {
        const targetDir = options.dir || (projectChanged ? '.' : currentDir);
        await loadDirectory(targetDir, !projectChanged && !options.dir && !!currentFile);
      }
    }

    async function openFile(targetProject, filePath, targetRootId = 'main') {
      return open(targetProject, { path: filePath, rootId: targetRootId || 'main', showList: false, scope: 'session', full: fullMode });
    }

    async function toggle(targetProject) {
      if (isOpen() && project?.id === targetProject?.id) {
        if (fullMode) {
          setFull(false);
          return;
        }
        hide();
        return;
      }
      await open(targetProject, { showList: true, scope: 'session', full: false });
    }

    async function followProject(targetProject) {
      if (!isOpen() || !targetProject || project?.id === targetProject.id) return;
      await open(targetProject, { rootId: 'main', showList: true, scope: listScope, full: fullMode });
    }

    sessionTabBtn.onclick = () => switchListScope('session');
    projectTabBtn.onclick = () => switchListScope('project');
    toggleTreeBtn.onclick = () => {
      showList = !showList;
      syncListVisibility();
      if (showList) {
        if (listScope === 'session') renderSessionFileList();
        else if (project) loadDirectory(currentDir || '.', !!currentFile);
      }
    };
    previewModeBtn.onclick = () => {
      viewMode = 'preview';
      renderFileContent();
    };
    sourceModeBtn.onclick = () => {
      viewMode = 'source';
      renderFileContent();
    };
    upBtn.onclick = () => {
      const parent = currentDir.includes('/') ? currentDir.slice(0, currentDir.lastIndexOf('/')) : '.';
      loadDirectory(parent);
    };
    refreshBtn.onclick = async () => {
      if (!project) return;
      const fileToReload = currentFile;
      const dirToReload = currentDir;
      if (fileToReload) {
        await loadFile(fileToReload, { force: true });
        if (listScope === 'session') renderSessionFileList();
        else await loadDirectory(dirToReload, true);
      } else if (listScope === 'session') {
        renderSessionFileList();
      } else {
        await loadDirectory(dirToReload);
      }
    };
    editExternalBtn.onclick = () => {
      if (!project || !currentFile) return;
      const targetProject = project;
      const targetFile = currentFile;
      const targetRootId = rootId;
      hide();
      agent.projectBrowser?.openFile?.(targetProject, targetFile, targetRootId);
    };
    closeBtn.onclick = () => hide();
    rootSelect.onchange = () => {
      rootId = rootSelect.value || 'main';
      loadDirectory('.');
    };

    const modeGroupContainer = !detached && (main.querySelector('.agent-header-modes .earth-mode-options') || main.querySelector('.agent-header-tools .earth-mode-options'));
    if (modeGroupContainer) {
      modeGroupContainer.setAttribute('aria-label', '右侧窗口控制');
      const currentProject = () => agent.projects?.find(p => p.id === (agent.detail?.session?.projectId || agent.project));

      earthButton = modeGroupContainer.querySelector('.earth-mode-option[aria-label="对话并列"]');
      fullButton = modeGroupContainer.querySelector('.earth-mode-option[aria-label="全屏地球"]');
      popoutButton = modeGroupContainer.querySelector('.earth-mode-option[aria-label="新的标签"]');

      headerButton = node('button', 'earth-mode-option file-panel-toggle');
      headerButton.type = 'button';
      headerButton.title = '右侧打开文件浏览';
      headerButton.setAttribute('aria-label', '文件浏览');
      headerButton.setAttribute('aria-pressed', 'false');
      headerButton.append(svgIcon('M3 4h18v16H3ZM11 4v16M14 9h4M14 13h4M14 17h2'));
      headerButton.onclick = () => {
        const target = currentProject();
        if (target) toggle(target).catch(error => setStatus(String(error)));
      };

      if (earthButton) {
        earthButton.onclick = () => {
          const target = currentProject();
          if (!target) return;
          if (isEarthOpen() && !isEarthFull()) {
            agent.earth?.setDisplayMode?.('chat').catch(error => setStatus(String(error)));
          } else {
            agent.earth?.setDisplayMode?.('split', target).catch(error => setStatus(String(error)));
          }
        };
      }

      if (fullButton) {
        fullButton.setAttribute('aria-label', '最大化右侧窗口');
        fullButton.replaceChildren(svgIcon('M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5'));
        fullButton.onclick = () => {
          const target = currentProject();
          if (isEarthOpen()) {
            agent.earth?.setDisplayMode?.(isEarthFull() ? 'split' : 'full', target).catch(error => setStatus(String(error)));
          } else if (isOpen()) {
            setFull(!fullMode);
          }
        };
      }

      if (popoutButton) {
        popoutButton.setAttribute('aria-label', '新窗口打开');
        popoutButton.replaceChildren(svgIcon('M14 4h6v6M20 4l-9 9M18 13v5a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h5'));
        popoutButton.onclick = () => {
          const target = currentProject();
          if (isEarthOpen()) {
            if (target) agent.earth?.setDisplayMode?.('tab', target).catch(error => setStatus(String(error)));
          } else if (isOpen()) {
            openInNewWindow();
          }
        };
      }

      // Order: [Earth split] [File browser] [Maximize right pane] [Open right pane in new window]
      if (earthButton) earthButton.after(headerButton);
      else modeGroupContainer.prepend(headerButton);
    }

    syncScopeTabs();
    syncListVisibility();
    syncHeaderButtons();

    return {
      open,
      openFile,
      toggle,
      setFull,
      openInNewWindow,
      followProject,
      setSessionFiles,
      hide,
      reset,
      isOpen,
      isFull,
      projectId: () => project?.id || null,
      syncHeaderButtons,
    };
  };
})();
