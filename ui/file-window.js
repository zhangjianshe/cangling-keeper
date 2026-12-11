(() => {
  'use strict';

  const params = new URLSearchParams(location.search);
  const projectId = params.get('project');
  const expectedOwner = params.get('account');
  const sessionId = params.get('session') || '';
  const initialScope = params.get('scope') === 'project' ? 'project' : 'session';
  const initialRoot = params.get('root') || 'main';
  const initialFile = params.get('file') || '';
  const initialDir = params.get('dir') || '.';

  const status = document.querySelector('#window-status');
  const agent = {
    identityEpoch: 0,
    detachedFileWindow: true,
    selected: sessionId || null,
    project: projectId || 'general',
    detail: {},
    projects: [],
  };
  let filePanel = null;
  let stopped = false;

  async function invoke(name, args = {}) {
    if (stopped) throw Error('文件窗口已停止同步，请刷新页面');
    const response = await fetch('/api/invoke/' + name, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(args),
    });
    const data = await response.json();
    if (!response.ok || !data.ok) {
      const message = String(data.error || '文件窗口请求失败');
      if (message.includes('账户已切换') || message.includes('不属于当前账号')) {
        stopped = true;
        agent.identityEpoch++;
        filePanel?.reset();
        status.textContent = '登录账户已切换，请从对话页面重新打开文件窗口。';
      }
      throw Error(message);
    }
    return data.result;
  }

  async function loadSessionOutputFiles(project) {
    if (!sessionId || !window.keeperFileOutputs) return [];
    try {
      const detail = await invoke('agent_session', { sessionId });
      const groups = detail.replyGroups || [];
      const alternatives = new Set(groups.flatMap(g => (g.allVersionIds || g.versionIds).slice(1)));
      const visible = (detail.messages || [])
        .filter(m => !alternatives.has(m.id))
        .map(m => {
          const group = groups.find(g => g.rootId === m.id);
          if (!group) return m;
          const chosen = detail.messages.find(v => v.id === group.selectedId);
          return chosen ? { ...chosen, displayCreatedAt: chosen.createdAt, createdAt: m.createdAt } : null;
        })
        .filter(Boolean);

      const dedup = new Map();
      const runs = detail.runs || [];
      const tasks = detail.tasks || [];
      for (const entry of visible) {
        if (entry.role !== 'assistant') continue;
        if (detail.modelPending && detail.streamingMessageId === entry.id) continue;
        const replyRuns = runs.filter(r => r.responseId === entry.id);
        const applied = window.keeperFileOutputs.collectAppliedOutputFiles(replyRuns);
        for (const item of applied) {
          dedup.set(`${item.rootId || 'main'}:${item.path}`, item);
        }
        const task = tasks.find(t => t.responseId === entry.id);
        const win = window.keeperFileOutputs.turnTimeWindow(entry, replyRuns, task);
        const candidates = win
          ? window.keeperFileOutputs.extractMentionedCandidatePaths(entry, replyRuns)
              .filter(p => !dedup.has(`main:${p}`))
          : [];
        if (candidates.length) {
          const stats = await Promise.all(
            candidates.map(p =>
              invoke('agent_project_browse', { projectId: project.id, rootId: 'main', path: p, action: 'stat' })
                .then(stat => [p, stat])
                .catch(() => [p, null])
            )
          );
          for (const [p, stat] of stats) {
            if (window.keeperFileOutputs.isModifiedInTurn(stat, win)) {
              dedup.set(`main:${p}`, { path: p, rootId: 'main', workspaceDirectory: '', created: false, verified: true });
            }
          }
        }
      }
      return Array.from(dedup.values()).reverse();
    } catch {
      return [];
    }
  }

  async function start() {
    try {
      if (!projectId) throw Error('缺少项目，请从对话页面打开文件浏览新窗口');
      const data = await invoke('agent_bootstrap');
      agent.ownerKey = data.accountKey || 'guest';
      if (expectedOwner && expectedOwner !== agent.ownerKey) {
        throw Error('登录账户已切换，请从对话页面重新打开文件窗口');
      }
      agent.projects = data.projects || [];
      const project = agent.projects.find(p => p.id === projectId);
      if (!project) throw Error('项目不在当前项目列表中，请在对话中选择项目后重新打开');
      document.title = project.name + ' · 文件浏览';
      filePanel = window.createKeeperFilePanel({ agent, invoke, showConversation() {} });
      const sessionFiles = await loadSessionOutputFiles(project);
      filePanel.setSessionFiles(sessionFiles);
      await filePanel.open(project, {
        scope: initialScope,
        rootId: initialRoot,
        path: initialFile || undefined,
        dir: initialDir || '.',
        showList: !initialFile || initialScope === 'session',
      });
      status.textContent = '';
    } catch (error) {
      status.textContent = String(error);
    }
  }

  window.addEventListener('pagehide', () => {
    stopped = true;
    filePanel?.reset();
  });

  start();
})();
