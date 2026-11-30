const { invoke } = window.__KEEPER__.core;
const { listen } = window.__KEEPER__.event;

const state = {
  section: "hosts", // "hosts" | "tunnels" | "certificates" | "proxy" | "repo"
  hosts: [],
  searchHosts: "",
  collapsedGroups: {}, // host catalog group name -> true when collapsed
  tunnels: [], // [{...tunnel, active}]
  certificates: [],
  selectedHostId: null,
  selectedTunnelId: null,
  selectedCertId: null,
  editingHostId: null,
  editingTunnelId: null,
  editingCertId: null,
  contextHostId: null,
  contextSetName: null,
  termId: null,
  connectedHostId: null,
  proxy: null, // shared ProxyStatus for every panel
  injections: {}, // hostId -> { active, remotePort, localEndpoint }
  updateProbe: null,
  updateBusy: false,
  roleBusy: false,
  appUpdate: null,
  appUpdateBusy: false,
  login: null, // { loggedIn, serverUrl, username, nickname }
  repoStatus: null, // { cloned, localPath, setName, totalFiles, downloaded, skipped, failed, error }
  softwareSets: [], // [{ name, kind, cloned, localPath, gitUrl, ... }]
  editingSetName: null,
  selectedSetName: "",
  repoPath: "", // relative path inside the synced set ("" = root)
  repoSyncing: false,
  repoRefreshing: false,
  hostSyncing: false,
  clusterPorts: {}, // hostId -> cangling-update listen port
  clusterFrameUrl: "",
  clusterFrameHostId: "",
  clusterConnecting: false,
  clusterConnectGen: 0,
};

const $ = (sel) => document.querySelector(sel);

const addBtnEl = $("#add-btn");
const sidebarAddRowEl = $("#sidebar-add-row");
const hostSearchBoxEl = $("#host-search-box");
const hostSearchInputEl = $("#host-search-input");
const hostListEl = $("#host-list");
const tunnelListEl = $("#tunnel-list");
const certListEl = $("#cert-list");
const setListEl = $("#set-list");
const emptyStateEl = $("#empty-state");
const emptyTitleEl = $("#empty-title");
const emptySubEl = $("#empty-sub");
const hostViewEl = $("#host-view");
const tunnelViewEl = $("#tunnel-view");
const certViewEl = $("#cert-view");
const proxyViewEl = $("#proxy-view");
const repoViewEl = $("#repo-view");
const proxySidebarEl = $("#proxy-sidebar");

const hostNameEl = $("#host-name");
const hostListToggleEl = $("#host-list-toggle");
const HOST_LIST_COLLAPSED_KEY = "ck-host-list-collapsed";
const hostConnEl = $("#host-conn");
const termToggleBtnEl = $("#term-toggle-btn");
const termStatusEl = $("#term-status");
const checkEnvBtnEl = $("#check-env-btn");
const resourceMgrBtnEl = $("#resource-mgr-btn");
const softwareSyncBtnEl = $("#software-sync-btn");
const softwareSyncModalEl = $("#software-sync-modal");
const softwareSyncModalHintEl = $("#software-sync-modal-hint");
const softwareSyncTreeEl = $("#software-sync-tree");
const softwareSyncSelectionSummaryEl = $("#software-sync-selection-summary");
const softwareSyncIncompleteEl = $("#software-sync-incomplete");
const softwareSyncSelectAllEl = $("#software-sync-select-all");
const softwareSyncClearEl = $("#software-sync-clear");
const confirmSoftwareSyncBtnEl = $("#confirm-software-sync-btn");
const cancelSoftwareSyncBtnEl = $("#cancel-software-sync-btn");
const terminalFrameEl = $("#terminal-frame");
const clusterFrameEl = $("#cluster-frame");
const clusterFrameUrlEl = $("#cluster-frame-url");
const clusterIframeEl = $("#cluster-iframe");
const clusterFrameRefreshEl = $("#cluster-frame-refresh");
const clusterFrameExternalEl = $("#cluster-frame-external");
const clusterFrameCloseEl = $("#cluster-frame-close");
const hostSyncProgressEl = $("#host-sync-progress");
const hostSyncProgressLabelEl = $("#host-sync-progress-label");
const hostSyncProgressPctEl = $("#host-sync-progress-pct");
const hostSyncProgressBarEl = $("#host-sync-progress-bar");
const hostSyncProgressDetailEl = $("#host-sync-progress-detail");
const injectBtnEl = $("#inject-proxy-btn");
const injectStatusEl = $("#inject-status");
const updateBtnEl = $("#btn-cangling-update");
const roleSwitchEl = $("#role-switch");
const updateRowEl = updateBtnEl ? updateBtnEl.closest(".header-update-row") : null;
const clusterTokenRowEl = $("#cluster-token-row");
const clusterTokenUrlTitleEl = $("#cluster-token-url-title");
const clusterTokenValueEl = $("#cluster-token-value");
const clusterTokenCopyEl = $("#cluster-token-copy");
const installRootCertBtnEl = $("#install-root-cert-btn");
let rootCertificateBusy = false;
const appUpdateBtnEl = $("#app-update-btn");
const serviceCloseBtnEl = $("#service-close-btn");
const loginBtnEl = $("#login-btn");
const loginModalEl = $("#login-modal");
const loginFormEl = $("#login-form");
const loginStatusEl = $("#login-status");
const syncBtnEl = $("#sync-btn");
const logoutBtnEl = $("#logout-btn");
const terminalEl = $("#terminal");

const tunnelNameEl = $("#tunnel-name");
const tunnelStatusEl = $("#tunnel-status");
const tLocalEl = $("#t-local");
const tLocalLabelEl = $("#t-local-label");
const tRemoteEl = $("#t-remote");
const tRemoteLabelEl = $("#t-remote-label");
const tSshEl = $("#t-ssh");
const tAuthEl = $("#t-auth");
const toggleTunnelBtnEl = $("#toggle-tunnel-btn");
const tunnelMoreMenuEl = $("#tunnel-more-menu");
let tunnelMoreBtnEl = null;
const certMoreMenuEl = $("#cert-more-menu");
let certMoreBtnEl = null;
const hostMoreBtnEl = $("#host-more-btn");
const hostMoreMenuEl = $("#host-more-menu");

const certNameEl = $("#cert-name");
const cKeypathEl = $("#c-keypath");
const cPubkeyEl = $("#c-pubkey");

const hostModalEl = $("#host-modal");
const hostFormEl = $("#host-form");
const hostModalTitleEl = $("#host-modal-title");
const hostAuthPasswordEl = $("#host-auth-password");
const hostAuthCertEl = $("#host-auth-cert");

const tunnelModalEl = $("#tunnel-modal");
const tunnelFormEl = $("#tunnel-form");
const tunnelModalTitleEl = $("#tunnel-modal-title");
const sshCmdInputEl = $("#ssh-cmd-input");
const tunnelAuthPasswordEl = $("#tunnel-auth-password");
const tunnelAuthCertEl = $("#tunnel-auth-cert");

const certModalEl = $("#cert-modal");
const certFormEl = $("#cert-form");
const certModalTitleEl = $("#cert-modal-title");
const certModalHintEl = $("#cert-modal-hint");
const saveCertBtnEl = $("#save-cert-btn");
const certSourceFieldsEl = $("#cert-source-fields");
const certImportFieldsEl = $("#cert-import-fields");

const repoStatusLineEl = $("#repo-status-line");
const repoSetTitleEl = $("#repo-set-title");
const repoPathEl = $("#repo-path");
const repoOpenPathBtnEl = $("#repo-open-path-btn");
const repoCloneUpdateBtnEl = $("#repo-clone-update-btn");
const setModalEl = $("#set-modal");
const setFormEl = $("#set-form");
const setModalTitleEl = $("#set-modal-title");
const repoProgressEl = $("#repo-progress");
const repoProgressLabelEl = $("#repo-progress-label");
const repoProgressPctEl = $("#repo-progress-pct");
const repoProgressBarEl = $("#repo-progress-bar");
const repoProgressDetailEl = $("#repo-progress-detail");
const repoUpBtnEl = $("#repo-up-btn");
const repoCurrentPathEl = $("#repo-current-path");
const repoTreeEl = $("#repo-tree");
const repoFileTitleEl = $("#repo-file-title");
const repoFileContentEl = $("#repo-file-content");

const ctxMenuEl = $("#ctx-menu");
const ctxEditHostBtnEl = $("#ctx-edit-host");
const ctxCopyHostBtnEl = $("#ctx-copy-host");
const ctxDeleteHostBtnEl = $("#ctx-delete-host");
const setCtxMenuEl = $("#set-ctx-menu");
const ctxEditSetBtnEl = $("#ctx-edit-set");
const ctxDeleteSetBtnEl = $("#ctx-delete-set");

// ---- xterm.js terminal ------------------------------------------------------

let term = null;
let fitAddon = null;

async function ensureTerminalFont() {
  try {
    await Promise.all([
      document.fonts.load('16px "Iosevka Term Web"'),
      document.fonts.load('italic 16px "Iosevka Term Web"'),
      document.fonts.load('700 16px "Iosevka Term Web"'),
      document.fonts.load('italic 700 16px "Iosevka Term Web"'),
    ]);
  } catch (_) {
    // Fall back to the CSS monospace stack if the bundled font fails to load.
  }
}

function initTerminal() {
  term = new Terminal({
    cursorBlink: true,
    fontSize: 16,
    fontFamily: '"Iosevka Term Web", "Cascadia Mono", "SF Mono", Menlo, Consolas, monospace',
    scrollback: 10000,
    theme: {
      background: "#ffffff",
      foreground: "#1f2328",
      cursor: "#0969da",
      cursorAccent: "#ffffff",
      selectionBackground: "#ddf4ff",
      black: "#24292e",
      red: "#cf222e",
      green: "#116329",
      yellow: "#4d2d00",
      blue: "#0969da",
      magenta: "#8250df",
      cyan: "#1b7c83",
      white: "#6e7781",
      brightBlack: "#57606a",
      brightRed: "#a40e26",
      brightGreen: "#1a7f37",
      brightYellow: "#633c01",
      brightBlue: "#218bff",
      brightMagenta: "#a475f9",
      brightCyan: "#3192aa",
      brightWhite: "#8c959f",
    },
  });

  fitAddon = new FitAddon.FitAddon();
  term.loadAddon(fitAddon);
  term.open(terminalEl);

  // Auto-fit whenever the terminal container changes size (first show,
  // window resize, layout changes). Avoids the initial shrink-to-zero issue.
  const resizeObserver = new ResizeObserver(() => {
    if (fitAddon && terminalEl.offsetWidth > 0 && terminalEl.offsetHeight > 0) {
      fitAddon.fit();
    }
  });
  resizeObserver.observe(terminalEl);

  term.onData((data) => {
    if (state.termId) {
      invoke("terminal_input", { termId: state.termId, data }).catch(() => {});
    }
  });

  term.onResize(({ cols, rows }) => {
    if (state.termId) {
      invoke("terminal_resize", { termId: state.termId, cols, rows }).catch(() => {});
    }
  });

  terminalEl.addEventListener("contextmenu", async (e) => {
    const selected = term.getSelection();
    if (!selected) return;
    e.preventDefault();

    let copied = false;
    try {
      await invoke("write_clipboard_text", { text: selected });
      copied = true;
    } catch (_) {}

    if (!copied) {
      const ta = document.createElement("textarea");
      ta.value = selected;
      ta.setAttribute("readonly", "");
      ta.style.position = "fixed";
      ta.style.left = "-9999px";
      document.body.appendChild(ta);
      ta.select();
      copied = document.execCommand("copy");
      ta.remove();
    }

    if (copied) {
      termStatusEl.textContent = "已复制";
      setTimeout(() => {
        termStatusEl.textContent = state.termId ? "Connected" : "Disconnected";
      }, 1500);
    } else {
      uiAlert("复制终端选中内容失败");
    }
    term.focus();
  });
}

function updateTerminalUI() {
  const connected = !!state.termId;
  termToggleBtnEl.textContent = connected ? "断开连接" : "连接";
  termToggleBtnEl.className = "btn " + (connected ? "danger" : "primary");
  termStatusEl.textContent = connected ? "Connected" : "Disconnected";
  termStatusEl.className = "status " + (connected ? "on" : "off");
  updateHostActionsUI();
  renderHostList();
  if (connected) {
    probeCanglingUpdate();
  } else {
    state.updateProbe = null;
  }
}

async function disconnectTerminal() {
  const id = state.termId;
  state.termId = null;
  state.connectedHostId = null;
  if (id) {
    await invoke("terminal_close", { termId: id }).catch(() => {});
  }
  term.reset();
  updateTerminalUI();
}

async function toggleTerminal() {
  if (state.termId) {
    await disconnectTerminal();
    return;
  }

  hideClusterFrame();
  const host = hostById(state.selectedHostId);
  if (!host) return;

  termToggleBtnEl.disabled = true;
  termToggleBtnEl.textContent = "连接中…";
  try {
    await autoInjectIfPossible(host);
    // Ensure the terminal is sized correctly right before connecting.
    if (fitAddon) fitAddon.fit();
    const termId = await invoke("start_terminal", {
      hostId: host.id,
      cols: term.cols,
      rows: term.rows,
    });
    state.termId = termId;
    state.connectedHostId = host.id;
    updateTerminalUI();
    term.focus();
  } catch (err) {
    uiAlert(`Error: ${err}`);
    updateTerminalUI();
  } finally {
    termToggleBtnEl.disabled = false;
  }
}

function hostInjectRemotePort(host) {
  const n = host && Number(host.inject_remote_port);
  return n > 0 ? n : 7890;
}

function updateInjectUI() {
  const hostId = state.selectedHostId;
  const host = hostById(hostId);
  const inj = hostId ? state.injections[hostId] : null;
  const active = !!(inj && inj.active);
  const proxy = currentProxy();
  const remotePort = hostInjectRemotePort(host);

  if (active) {
    injectBtnEl.textContent = "关闭代理";
    injectBtnEl.className = "ctx-item danger";
    injectBtnEl.disabled = false;
    injectBtnEl.title = `ssh -N -R ${inj.remotePort}:${inj.localEndpoint} — 点击关闭`;
    injectStatusEl.textContent = `已注入 ${inj.remotePort} → ${inj.localEndpoint}`;
    injectStatusEl.className = "status on";
    return;
  }

  injectBtnEl.textContent = "注入代理";
  injectBtnEl.className = "ctx-item";
  injectBtnEl.disabled = false;
  injectBtnEl.title = proxy
    ? `ssh -N -R ${remotePort}:${proxy.endpoint}`
    : `连接或点击后检测本地代理，注入到远端 ${remotePort}`;
  injectStatusEl.textContent = proxy ? "未注入（连接时自动注入）" : "连接时将检测并注入";
  injectStatusEl.className = "status off";
}

async function autoInjectIfPossible(host) {
  if (!host || hostInjected(host.id)) return;
  injectBtnEl.disabled = true;
  injectBtnEl.textContent = "检测注入…";
  try {
    const info = await invoke("inject_proxy", { hostId: host.id });
    state.injections[host.id] = info;
  } catch (_) {
    // Connect still proceeds if no local proxy is found.
  } finally {
    updateInjectUI();
  }
}

async function loadInjections() {
  const list = await invoke("list_proxy_injections");
  state.injections = {};
  for (const item of list) {
    state.injections[item.hostId] = item;
  }
  updateInjectUI();
}

async function toggleInject() {
  const host = hostById(state.selectedHostId);
  if (!host) return;
  const inj = state.injections[host.id];
  injectBtnEl.disabled = true;
  try {
    if (inj && inj.active) {
      injectBtnEl.textContent = "断开中…";
      await invoke("uninject_proxy", { hostId: host.id });
      state.injections[host.id] = {
        active: false,
        remotePort: hostInjectRemotePort(host),
        localEndpoint: "",
      };
    } else {
      injectBtnEl.textContent = "检测注入…";
      const info = await invoke("inject_proxy", { hostId: host.id });
      state.injections[host.id] = info;
    }
  } catch (err) {
    uiAlert(`Error: ${err}`);
  } finally {
    updateInjectUI();
    if (state.termId) probeCanglingUpdate();
  }
}

function hostInjected(hostId) {
  const inj = hostId ? state.injections[hostId] : null;
  return !!(inj && inj.active);
}

function updateUpdateBtnAlign() {
  const left = !currentProxy();
  updateBtnEl.classList.toggle("align-left", left);
  if (updateRowEl) updateRowEl.classList.toggle("align-left", left);
}

function currentRole() {
  const p = state.updateProbe;
  const role = p && p.role ? String(p.role).toLowerCase() : "";
  if (role === "master" || role === "worker" || role === "standalone") return role;
  return p && p.installed ? "standalone" : "";
}

function roleLabel(role) {
  if (role === "master") return "Master";
  if (role === "worker") return "Worker";
  return "独立模式";
}

function clusterToken() {
  const p = state.updateProbe;
  return (p && (p.clusterToken || p.token) ? String(p.clusterToken || p.token) : "").trim();
}

function clusterMasterUrl() {
  const p = state.updateProbe;
  return (p && p.masterUrl ? String(p.masterUrl) : "").trim();
}

function getDefaultMasterUrlFromGroup() {
  const hostId = state.selectedHostId;
  const host = (state.hosts || []).find(h => h.id === hostId);
  if (!host || !host.catalog) return "";
  const mastersInGroup = (state.hosts || []).filter(h =>
    h.id !== hostId && h.catalog === host.catalog
  );
  for (const m of mastersInGroup) {
    if (m.hostname) {
      return `http://${m.hostname}:80`;
    }
  }
  return "";
}

function renderClusterToken() {
  const connected = !!state.termId;
  const role = currentRole();
  const show = connected && (role === "master" || role === "worker");
  const p = state.updateProbe;
  const masterUrl = (p && p.masterUrl) || "";
  const token = clusterToken();
  clusterTokenRowEl.classList.toggle("hidden", !show);
  if (show) {
    if (role === "master") {
      clusterTokenUrlTitleEl.textContent = masterUrl || "主节点（未配置凭证）";
    } else if (role === "worker") {
      clusterTokenUrlTitleEl.textContent = "工作节点" + (masterUrl ? ` · ${masterUrl}` : "");
    }
    clusterTokenValueEl.textContent = token || "未设置";
    clusterTokenValueEl.title = masterUrl ? `${masterUrl} · 令牌: ${token}` : token;
    clusterTokenCopyEl.disabled = !token;
  } else {
    clusterTokenUrlTitleEl.textContent = "";
    clusterTokenValueEl.textContent = "";
    clusterTokenValueEl.title = "";
    clusterTokenCopyEl.disabled = true;
  }
}

async function copyClusterToken() {
  const masterUrl = clusterMasterUrl();
  const token = clusterToken();
  if (!token) return;
  // Full URL + token when available, otherwise just the token.
  const copyText = masterUrl || token;
  let ok = false;
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(copyText);
      ok = true;
    }
  } catch (_) {}
  if (!ok) {
    const ta = document.createElement("textarea");
    ta.value = copyText;
    ta.setAttribute("readonly", "");
    ta.style.position = "fixed";
    ta.style.left = "-9999px";
    document.body.appendChild(ta);
    ta.select();
    ok = document.execCommand("copy");
    ta.remove();
  }
  const prev = clusterTokenCopyEl.textContent;
  clusterTokenCopyEl.textContent = ok ? "已复制" : "复制失败";
  setTimeout(() => {
    clusterTokenCopyEl.textContent = prev;
  }, 1500);
  if (!ok) uiAlert("复制集群凭证失败");
}

function renderRoleSwitch() {
  const connected = !!state.termId;
  const p = state.updateProbe;
  const installed = !!(p && p.installed);
  const busy = state.roleBusy || state.updateBusy;
  const role = currentRole();
  renderClusterToken();

  if (!connected || !installed) {
    roleSwitchEl.classList.add("hidden");
    roleSwitchEl.classList.remove("disabled");
    roleSwitchEl.querySelectorAll(".seg-opt").forEach((btn) => {
      btn.classList.remove("active");
      btn.setAttribute("aria-checked", "false");
      btn.disabled = true;
    });
    return;
  }

  roleSwitchEl.classList.remove("hidden");
  roleSwitchEl.classList.toggle("disabled", busy);
  roleSwitchEl.querySelectorAll(".seg-opt").forEach((btn) => {
    const on = btn.dataset.role === role;
    btn.classList.toggle("active", on);
    btn.setAttribute("aria-checked", on ? "true" : "false");
    btn.disabled = busy;
  });
  roleSwitchEl.title = busy
    ? "正在切换运行模式…"
    : `当前运行模式：${roleLabel(role)}${p && p.master ? ` · master ${p.master}` : ""}`;
}

function setUpdateButton({ disabled = false, text = "更新程序", title = "", cls = "", hidden = false } = {}) {
  updateBtnEl.disabled = disabled;
  updateBtnEl.textContent = text;
  updateBtnEl.title = title;
  updateBtnEl.classList.remove("primary", "up-to-date", "error", "hidden");
  if (cls) updateBtnEl.classList.add(cls);
  if (hidden) updateBtnEl.classList.add("hidden");
  updateUpdateBtnAlign();
}

function renderSoftwareSyncBtn() {
  if (!softwareSyncBtnEl) return;
  const hasHost = !!hostById(state.selectedHostId);
  softwareSyncBtnEl.disabled = !hasHost || state.hostSyncing;
  softwareSyncBtnEl.textContent = state.hostSyncing ? "同步中…" : "软件同步";
}

function hideHostSyncProgress() {
  if (!hostSyncProgressEl) return;
  hostSyncProgressEl.classList.add("hidden");
  hostSyncProgressBarEl.style.width = "0%";
  hostSyncProgressPctEl.textContent = "0%";
  hostSyncProgressLabelEl.textContent = "同步中";
  hostSyncProgressDetailEl.textContent = "";
}

function fileTransferHint(bytesDone, bytesTotal) {
  const done = Number(bytesDone) || 0;
  const total = Number(bytesTotal) || 0;
  if (total > 0) return `${formatBytes(done)} / ${formatBytes(total)}`;
  if (done > 0) return formatBytes(done);
  return "";
}

function renderHostSyncProgress(p) {
  if (!hostSyncProgressEl) return;
  hostSyncProgressEl.classList.remove("hidden");
  const current = p.current || 0;
  const total = p.total || 0;
  const overallDone = Number(p.overallDone) || 0;
  const overallTotal = Number(p.overallTotal) || 0;
  const bytesDone = Number(p.bytesDone) || 0;
  const bytesTotal = Number(p.bytesTotal) || 0;
  let pct = 0;
  if (overallTotal > 0) {
    pct = Math.min(100, (overallDone / overallTotal) * 100);
  } else if (total > 0) {
    pct = Math.min(100, (current / total) * 100);
  }
  const action =
    p.action === "upload"
      ? "上传"
      : p.action === "skip"
        ? "跳过"
        : p.action === "fail"
          ? "失败"
          : p.action === "compare"
            ? "比对"
            : p.action === "index"
              ? "初始化指纹"
            : p.action || "同步";
  const fileSize = fileTransferHint(bytesDone, bytesTotal);
  const countPart = total > 0 ? `${current}/${total}` : "";
  hostSyncProgressLabelEl.textContent = ["软件同步", countPart, action, fileSize]
    .filter(Boolean)
    .join(" · ");
  hostSyncProgressPctEl.textContent = `${pct.toFixed(pct >= 10 ? 0 : 1)}%`;
  hostSyncProgressBarEl.style.width = `${pct}%`;
  const overall =
    overallTotal > 0
      ? `合计 ${formatBytes(overallDone)} / ${formatBytes(overallTotal)}`
      : "";
  hostSyncProgressDetailEl.textContent = [p.file || "", overall].filter(Boolean).join(" · ");
}

function hostHttpHost(hostname) {
  const h = String(hostname || "").trim();
  if (!h) return "";
  if (h.includes(":") && !h.startsWith("[")) return `[${h}]`;
  return h;
}

function clusterMgrPort(hostId) {
  const p = state.updateProbe;
  if (hostId && state.selectedHostId === hostId && p && Number(p.port) > 0) {
    return Number(p.port);
  }
  const cached = hostId ? Number(state.clusterPorts[hostId] || 0) : 0;
  if (cached > 0) return cached;
  const host = hostById(hostId);
  return Number(host && host.update_port) > 0 ? Number(host.update_port) : 5400;
}

function clusterMgrUrl(host) {
  if (!host || !host.hostname) return "";
  const hostPart = hostHttpHost(host.hostname);
  const port = clusterMgrPort(host.id);
  return `http://${hostPart}:${port}/console`;
}

function renderClusterMgrBtn() {
  if (!resourceMgrBtnEl) return;
  const host = hostById(state.selectedHostId);
  const url = state.clusterFrameUrl || clusterMgrUrl(host);
  const open = clusterFrameEl && !clusterFrameEl.classList.contains("hidden");
  resourceMgrBtnEl.disabled = !host || state.clusterConnecting;
  resourceMgrBtnEl.classList.toggle("active", !!open);
  if (state.clusterConnecting) {
    resourceMgrBtnEl.title = "正在探测该主机 cangling-update 端口…";
  } else if (open && url) {
    resourceMgrBtnEl.title = `已打开 ${url}`;
  } else if (url) {
    resourceMgrBtnEl.title = `打开 ${url}`;
  } else {
    resourceMgrBtnEl.title = "打开该主机 cangling-update 控制台";
  }
}

function rememberClusterPort(hostId, port) {
  const n = Number(port) || 0;
  if (!hostId || n <= 0) return;
  state.clusterPorts[hostId] = n;
  if (state.updateProbe && state.selectedHostId === hostId) {
    state.updateProbe.port = n;
  }
}

function hideClusterFrame() {
  state.clusterConnectGen += 1;
  state.clusterFrameHostId = "";
  state.clusterConnecting = false;
  if (!clusterFrameEl) {
    return;
  }
  clusterFrameEl.classList.add("hidden");
  if (terminalFrameEl) terminalFrameEl.classList.remove("hidden");
  if (clusterIframeEl) clusterIframeEl.src = "about:blank";
  state.clusterFrameUrl = "";
  if (clusterFrameUrlEl) clusterFrameUrlEl.textContent = "";
  if (fitAddon && terminalEl && terminalEl.offsetWidth > 0 && terminalEl.offsetHeight > 0) {
    fitAddon.fit();
  }
  renderClusterMgrBtn();
}

function consoleUrlForDisplay(url) {
  try {
    const u = new URL(url);
    u.searchParams.delete("token");
    u.searchParams.delete("access_token");
    let shown = u.toString();
    if (shown.endsWith("?")) shown = shown.slice(0, -1);
    return shown;
  } catch (_) {
    return String(url || "");
  }
}

function showClusterFrame(url, { reload = false } = {}) {
  if (!clusterFrameEl || !clusterIframeEl || !url) return;
  state.clusterFrameUrl = url;
  if (clusterFrameUrlEl) {
    const shown = consoleUrlForDisplay(url);
    clusterFrameUrlEl.textContent = shown;
    clusterFrameUrlEl.title = shown;
  }
  if (terminalFrameEl) terminalFrameEl.classList.add("hidden");
  clusterFrameEl.classList.remove("hidden");
  if (reload || clusterIframeEl.src !== url) clusterIframeEl.src = url;
  renderClusterMgrBtn();
}

function updateHostActionsUI() {
  renderSoftwareSyncBtn();
  renderClusterMgrBtn();
  const connected = !!state.termId;
  if (!connected) {
    setUpdateButton({ disabled: true, hidden: true });
    renderRoleSwitch();
    return;
  }

  renderRoleSwitch();

  if (state.updateBusy) {
    return;
  }

  const p = state.updateProbe;
  if (!hostInjected(state.selectedHostId) && !(p && p.localPackageAvailable)) {
    setUpdateButton({ disabled: true, title: "需要先注入代理" });
    return;
  }

  if (!p) {
    setUpdateButton({ disabled: true, text: "检测中…", title: "正在检查 cangling-update…" });
    return;
  }

  if (!p.supported) {
    setUpdateButton({ disabled: true, title: `不支持的架构：${p.arch}` });
    return;
  }

  if (p.installed) {
    const ver = p.version ? ` ${p.version}` : "";
    const run = p.active ? "运行中" : "已安装";
    if (p.versionError) {
      setUpdateButton({
        disabled: false,
        text: "重新检测",
        title: `${run}${ver} · ${p.arch} · 获取最新版本失败：${p.versionError}`,
        cls: "error",
      });
    } else if (p.updateAvailable) {
      setUpdateButton({
        disabled: false,
        text: `更新到 ${p.latest}`,
        title: `${run}${ver} · ${p.arch} · ${p.updateSource === "local" ? "本地软件仓库" : "服务器"}最新 ${p.latest} · 点击后更新并重启`,
        cls: "primary",
      });
    } else {
      setUpdateButton({
        disabled: true,
        text: p.updateSource === "local" ? "无需更新" : "已是最新版本",
        title: p.updateSource === "local"
          ? `${run}${ver} · ${p.arch} · 当前版本不低于本地软件仓库 ${p.latest || "—"}`
          : `${run}${ver} · ${p.arch} · 已是最新版本（服务器 ${p.latest || "—"}）`,
        cls: "up-to-date",
      });
    }
  } else {
    setUpdateButton({
      disabled: false,
      text: "安装更新程序",
      title: p.localPackageAvailable
        ? `未安装 · ${p.arch} · 点击后从本地软件仓库安装`
        : `未安装 · ${p.arch} · 点击后经代理下载并 install-service`,
      cls: "primary",
    });
  }
}

async function probeCanglingUpdate() {
  const hostId = state.selectedHostId;
  if (!state.termId || !hostId) return;
  if (state.updateBusy || state.roleBusy) return;

  const injected = hostInjected(hostId);
  if (injected) {
    setUpdateButton({ disabled: true, text: "检测中…", title: "正在检查 cangling-update…" });
  }
  try {
    state.updateProbe = await invoke("probe_cangling_update", { hostId });
  } catch (err) {
    state.updateProbe = null;
    renderRoleSwitch();
    if (injected) {
      setUpdateButton({ disabled: false, text: "重新检测", title: String(err), cls: "error" });
    } else {
      updateHostActionsUI();
    }
    return;
  }
  const port = Number(state.updateProbe && state.updateProbe.port) || 0;
  if (port > 0) {
    state.clusterPorts[hostId] = port;
    const host = hostById(hostId);
    if (host && host.owned && Number(host.update_port) !== port) {
      host.update_port = port;
      invoke("update_host", { host }).catch((err) => {
        console.warn("注册 cangling-update 端口失败", err);
      });
    }
  }
  updateHostActionsUI();
}

function writeActionLog(title, text) {
  if (!term) return;
  const body = (text || "").replace(/\n/g, "\r\n");
  term.write(`\r\n\x1b[90m[${title}]\x1b[0m\r\n${body}\r\n`);
}

function shortUpdateError(err) {
  const line = String(err || "")
    .split("\n")
    .map((s) => s.trim())
    .find(Boolean) || "更新失败";
  return line.length > 36 ? line.slice(0, 34) + "…" : line;
}

async function applyCanglingUpdate({ busy, status, port = null }) {
  const hostId = state.selectedHostId;
  state.updateBusy = true;
  setUpdateButton({ disabled: true, text: busy, title: status, cls: "primary" });
  renderRoleSwitch();
  let failed = false;
  try {
    const result = await invoke("run_cangling_update", { hostId, port });
    writeActionLog(
      result.action === "install" ? "安装更新程序" : "更新程序",
      [result.stdout, result.stderr].filter(Boolean).join("\n")
    );
    setUpdateButton({
      disabled: true,
      text: result.action === "install" ? "安装完成" : "更新完成",
      title: status,
      cls: "up-to-date",
    });
  } catch (err) {
    failed = true;
    const msg = String(err);
    writeActionLog("更新程序失败", msg);
    setUpdateButton({
      disabled: false,
      text: shortUpdateError(msg),
      title: msg,
      cls: "error",
    });
    uiAlert(`更新失败: ${msg}`);
  } finally {
    state.updateBusy = false;
    if (!failed) await probeCanglingUpdate();
  }
}

async function onRoleSwitchClick(role) {
  const hostId = state.selectedHostId;
  if (!hostId || !state.termId) return;
  if (state.roleBusy || state.updateBusy) return;
  const p = state.updateProbe;
  if (!p || !p.installed) {
    uiAlert("请先安装更新程序");
    return;
  }

  const current = currentRole();
  let token = "";
  let master = p.master || "";
  let port = null;
  // hoisted so both branches can use them
  let clipMaster = "", clipToken = "";

  if (role === "master" || role === "worker") {
    if (!p.tokenSet) {
      // Read clipboard and parse URL+token when switching to worker
      if (role === "worker") {
        try {
          const clip = await navigator.clipboard.readText();
          if (clip) {
            // expected format: http://host:port/token?THETOKEN
            let m = clip.match(/^(https?:\/\/[^\/]+(?:\:\d+)?)\/token\?(.+)$/);
            if (m) { clipMaster = m[1]; clipToken = m[2].trim(); }
            else {
              // fallback: /?token= or ?token= pattern
              m = clip.match(/^(https?:\/\/[^\/]+(?:\:\d+)?)\/?\?token=(.+)$/);
              if (m) { clipMaster = m[1]; clipToken = m[2].trim(); }
            }
          }
        } catch (_) {/* clipboard read requires permission */}
      }
      const entered = await uiPrompt(
        "集群共享令牌（master / worker 必须一致）",
        clipToken || "",
        "集群令牌"
      );
      if (entered == null) return;
      token = String(entered).trim();
      if (!token) {
        uiAlert("集群角色需要填写共享令牌");
        return;
      }
    }
    if (role === "worker") {
      const defaultMaster = clipMaster || master || getDefaultMasterUrlFromGroup();
      const entered = await uiPrompt(
        "主节点地址，例如 http://10.0.0.1:80（留空则 UDP 自动发现）",
        defaultMaster,
        "主节点 URL + 集群令牌"
      );
      if (entered == null) return;
      master = String(entered).trim();
    } else {
      master = "";
      const probedPort = Number(p.port);
      const defaultPort = Number.isInteger(probedPort) && probedPort >= 1 && probedPort <= 65535
        ? String(probedPort)
        : "5400";
      const enteredPort = await uiPrompt(
        "请输入 Master 的 HTTP 监听端口",
        defaultPort,
        "Master 端口"
      );
      if (enteredPort == null) return;
      const portText = String(enteredPort).trim();
      if (!/^\d+$/.test(portText)) {
        uiAlert("端口必须是 1 到 65535 之间的整数", "Master 端口");
        return;
      }
      port = Number(portText);
      if (!Number.isInteger(port) || port < 1 || port > 65535) {
        uiAlert("端口必须是 1 到 65535 之间的整数", "Master 端口");
        return;
      }
    }
  }

  const extra =
    role === "worker" && master
      ? `，主节点 ${master}`
      : role === "worker"
        ? "，自动发现主节点"
        : role === "master"
          ? `，端口 ${port}`
          : "";
  const same = current === role ? "重新" : "";
  if (
    !(await uiConfirm(
      `将把本机 cangling-update 服务${same}注册为「${roleLabel(role)}」并重启${extra}。继续？`,
      "切换运行模式"
    ))
  ) {
    return;
  }

  state.roleBusy = true;
  renderRoleSwitch();
  try {
    const result = await invoke("set_cangling_role", {
      hostId,
      role,
      token,
      master,
      port,
    });
    writeActionLog(
      `运行模式 → ${roleLabel(result.role)}`,
      [result.stdout, result.stderr].filter(Boolean).join("\n")
    );
    if (state.updateProbe) {
      state.updateProbe.role = result.role;
      state.updateProbe.active = result.active;
      state.updateProbe.tokenSet = result.tokenSet;
      state.updateProbe.master = result.master || "";
      if (token) state.updateProbe.clusterToken = token;
      if (result.masterUrl) state.updateProbe.masterUrl = result.masterUrl;
    }
  } catch (err) {
    writeActionLog("切换运行模式失败", String(err));
    uiAlert(`切换运行模式失败: ${err}`);
  } finally {
    state.roleBusy = false;
    await probeCanglingUpdate();
  }
}

async function onCanglingUpdateClick() {
  const hostId = state.selectedHostId;
  if (!hostId || !state.termId) return;
  if (state.updateBusy) return;
  let p = state.updateProbe;
  if (!hostInjected(hostId) && !(p && p.localPackageAvailable)) {
    uiAlert("请先注入代理");
    return;
  }

  // The button is rendered from this probe already. Re-probing here races the
  // automatic probe and can redraw "安装更新程序" before the install flow starts.
  // run_cangling_update performs its own authoritative probe before changing
  // anything on the host.
  if (!p) {
    setUpdateButton({
      disabled: true,
      text: "检测中…",
      title: "正在检查当前版本…",
      cls: "primary",
    });
    await probeCanglingUpdate();
    p = state.updateProbe;
  }
  if (!p) return;

  if (!p.supported) {
    uiAlert(`不支持的架构：${p.arch}`);
    return;
  }

  if (!p.installed) {
    const configuredPort = clusterMgrPort(hostId);
    const enteredPort = await uiPrompt(
      "请输入 cangling-update 的 HTTP 监听端口",
      String(configuredPort),
      "安装端口"
    );
    if (enteredPort == null) return;
    const portText = String(enteredPort).trim();
    if (!/^\d+$/.test(portText)) {
      uiAlert("端口必须是 1 到 65535 之间的整数", "安装端口");
      return;
    }
    const port = Number(portText);
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      uiAlert("端口必须是 1 到 65535 之间的整数", "安装端口");
      return;
    }
    await applyCanglingUpdate({
      busy: "安装中…",
      status: `正在下载并安装 cangling-update（端口 ${port}）…`,
      port,
    });
    return;
  }

  // Service already installed: compare with the local repository first,
  // falling back to the published server when no local package is available.
  if (p.versionError) {
    uiAlert(`检查更新失败：${p.versionError}`);
    return;
  }
  if (!p.updateAvailable) {
    updateHostActionsUI();
    return;
  }

  await applyCanglingUpdate({
    busy: "更新中…",
    status: `正在下载并更新到 ${p.latest}…`,
  });
}

// ---- local operating-system root certificate --------------------------------
function renderRootCertificateStatus(info) {
  const status=document.getElementById('settings-root-status');if(status)status.textContent=info.message+' · SHA-256：'+info.fingerprint;
  installRootCertBtnEl.textContent = info.installed ? "根证书已安装" : "安装根证书";
  installRootCertBtnEl.disabled = info.installed || !info.supported;
  installRootCertBtnEl.title = `${info.message}\nSHA-256：${info.fingerprint}`;
}

async function loadRootCertificateStatus() {
  try {
    renderRootCertificateStatus(await invoke("get_root_certificate_status"));
  } catch (error) {
    installRootCertBtnEl.title = `无法检查根证书：${error}；点击重试`;
  }
}

async function installRootCertificate() {
  if (rootCertificateBusy) return;
  rootCertificateBusy = true;
  installRootCertBtnEl.disabled = true;
  installRootCertBtnEl.textContent = "检查证书…";
  try {
    const info = await invoke("get_root_certificate_status");
    if (!info.supported) throw new Error(info.message);
    if (info.installed) { renderRootCertificateStatus(info); return; }
    const confirmed = await uiConfirm(
      `将在当前 Keeper 服务所在电脑上信任“Cangling Local Root CA”，用于苍灵程序签名和内部 HTTPS 证书验证。\n\n${info.message}\n\nSHA-256 指纹：\n${info.fingerprint}\n\n安装不会保证消除 SmartScreen 提示。是否继续？`,
      "安装苍灵根证书"
    );
    if (!confirmed) return;
    installRootCertBtnEl.textContent = "等待系统授权…";
    const result = await invoke("install_root_certificate", { confirmed: true });
    renderRootCertificateStatus(result);
    await uiAlert("苍灵根证书已安装到系统信任库。部分浏览器或程序可能需要重新启动。", "安装成功");
  } catch (error) {
    await uiAlert(`根证书安装未完成：${error}`, "安装根证书");
  } finally {
    rootCertificateBusy = false;
    installRootCertBtnEl.disabled = false;
    installRootCertBtnEl.textContent = "安装根证书";
    await loadRootCertificateStatus();
  }
}

// ---- app self-update -------------------------------------------------------

function renderBrandUpdate(s) {
  const hint=document.getElementById('agent-brand-update');if(!hint)return;
  const available=!!(s?.updateAvailable && !s.error);
  hint.hidden=!available;
  hint.textContent=available?'有新版本':'';
  hint.title=available?'发现新版本 '+s.latest+'，点击查看更新':'';
  hint.setAttribute('aria-label',available?'发现新版本 '+s.latest+'，查看更新':'查看更新');
}
function renderAppUpdate() {
  const s = state.appUpdate;
  renderBrandUpdate(s);
  const current=document.getElementById('account-current-version');
  const status=document.getElementById('account-update-status');
  if(current && s?.current)current.textContent=s.current;
  if(status){status.textContent=!s?'尚未检查更新':s.error?'检查失败：'+s.error:s.updateAvailable?'发现新版本 '+s.latest:'已是最新版本';status.classList.toggle('update-available',!!s?.updateAvailable);}

  if (!s) {
    appUpdateBtnEl.textContent = "检查更新";
    appUpdateBtnEl.className = "btn app-update-btn";
    appUpdateBtnEl.disabled = false;
    appUpdateBtnEl.title = "检查应用更新";
    appUpdateBtnEl.classList.remove("hidden");
    return;
  }
  if (s.error) {
    appUpdateBtnEl.textContent = "更新检查失败";
    appUpdateBtnEl.className = "btn app-update-btn error";
    appUpdateBtnEl.disabled = false;
    appUpdateBtnEl.title = `${s.error}（当前 ${s.current}）· 点击重试`;
  } else if (s.updateAvailable) {
    appUpdateBtnEl.textContent = `更新至 ${s.latest}`;
    appUpdateBtnEl.className = "btn app-update-btn primary";
    appUpdateBtnEl.disabled = false;
    appUpdateBtnEl.title = `当前 ${s.current} · 服务器最新 ${s.latest} · 更新并重启当前 Keeper`;
  } else {
    appUpdateBtnEl.textContent = "已是最新";
    appUpdateBtnEl.className = "btn app-update-btn up-to-date";
    appUpdateBtnEl.disabled = true;
    appUpdateBtnEl.title = `当前 ${s.current} 已是最新版本`;
  }
  appUpdateBtnEl.classList.remove("hidden");
}

async function checkAppUpdate() {
  const status=document.getElementById('account-update-status');if(status)status.textContent='正在检查更新…';
  appUpdateBtnEl.disabled = true;
  appUpdateBtnEl.textContent = "检查中…";
  appUpdateBtnEl.classList.remove("hidden");
  try {
    state.appUpdate = await invoke("check_app_update");
  } catch (err) {
    state.appUpdate = {
      current: "",
      latest: "",
      updateAvailable: false,
      error: String(err),
    };
  }
  renderAppUpdate();
}

function applyAppUpdateProgress(p) {
  if (!appUpdateBtnEl) return;
  const pct = Number(p && p.pct);
  const received = Number(p && p.received) || 0;
  const total = Number(p && p.total) || 0;
  const size = total
    ? `${formatBytes(received)} / ${formatBytes(total)}`
    : received
      ? formatBytes(received)
      : "";
  let text = "下载更新中…";
  let title = "正在下载更新";
  if (p && p.phase === "install") {
    text = "正在安装…";
    title = "下载完成，正在安装并重启";
  } else if (Number.isFinite(pct) && total > 0) {
    text = `下载中 ${pct}%`;
    title = size;
  } else if (received > 0) {
    text = `下载中 ${formatBytes(received)}`;
    title = size || "正在下载更新";
  }
  const status=document.getElementById('account-update-status');if(status)status.textContent=text;
  appUpdateBtnEl.disabled = true;
  appUpdateBtnEl.textContent = text;
  appUpdateBtnEl.title = title;
  appUpdateBtnEl.className = "btn app-update-btn primary";
  appUpdateBtnEl.classList.remove("hidden");
}

async function onAppUpdateClick() {
  if (state.appUpdateBusy) return;
  const s = state.appUpdate;
  if (!s || !s.updateAvailable) {
    await checkAppUpdate();
    return;
  }
  if (!s.downloadUrl) {
    uiAlert("当前平台没有可用的更新包");
    return;
  }
  state.appUpdateBusy = true;
  applyAppUpdateProgress({phase: "download"});
  try {
    const result = await invoke("apply_app_update");
    applyAppUpdateProgress({phase: "install"});
    await new Promise(resolve => setTimeout(resolve, 1500));
    for (let attempt = 0; attempt < 90; attempt++) {
      try {
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 2000);
        const health = await fetch("/api/health", {cache: "no-store", signal: controller.signal}).then(r => r.json());
        clearTimeout(timeout);
        const status = await invoke("app_update_result");
        if (health.version === result.latest.replace(/^v/, "") && status?.phase === "complete") {
          location.reload(); return;
        }
        if (status?.version === result.latest && (status.phase === "rolled_back" || status.phase === "error")) {
          const error = new Error(status.message); error.updateFailed = true; throw error;
        }
      } catch (error) {
        if (error.updateFailed) throw error;
      }
      await new Promise(resolve => setTimeout(resolve, 1000));
    }
    throw new Error("等待更新重启超时，请刷新页面检查程序状态");
  } catch (error) {
    state.appUpdateBusy = false;
    await checkAppUpdate();
    uiAlert(`更新失败：${error}`);
  }
}

// ---- login & host sync -----------------------------------------------------

function renderLoginStatus() {
  const s = state.login || { loggedIn: false };
  if (s.loggedIn) {
    loginBtnEl.textContent = s.nickname || s.username || "已登录";
    loginBtnEl.title = `已登录 ${s.username} · ${s.serverUrl}`;
    loginBtnEl.classList.add("logged-in");
  } else {
    loginBtnEl.textContent = "登录";
    loginBtnEl.title = "登录到维护中心服务器";
    loginBtnEl.classList.remove("logged-in");
  }
  const serverLabel=document.getElementById('account-server-url');if(serverLabel)serverLabel.textContent=s.serverUrl || '尚未设置';
  updateSyncBtn();
  window.dispatchEvent(new CustomEvent("keeper-login-state", { detail: {
    loggedIn: !!s.loggedIn, username: s.username || "", nickname: s.nickname || "",
    avatar: s.avatar || "", serverUrl: s.serverUrl || "", userId: s.userId || 0,
  }}));
}

function updateSyncBtn() {
  const s = state.login || { loggedIn: false };
  syncBtnEl.classList.toggle("hidden", !s.loggedIn);
}

let loginCaptchaSequence=0;
let loginCaptchaTimer;

function openLoginModal() {
  const s = state.login || {};
  const f = loginFormEl.elements;
  f.server_url.value = s.serverUrl || "";
  f.code.value="";f.captcha_uuid.value="";document.getElementById("login-captcha-image").hidden=true;
  f.username.value = s.username || "";
  f.password.value = "";
  loginStatusEl.textContent = "";
  loginStatusEl.classList.add("hidden");
  logoutBtnEl.classList.toggle("hidden", !s.loggedIn);
  loginModalEl.classList.remove("hidden");
  (s.loggedIn ? logoutBtnEl : f.username).focus();
  refreshLoginCaptcha();
}

function closeLoginModal() {
  ++loginCaptchaSequence;clearTimeout(loginCaptchaTimer);
  loginModalEl.classList.add("hidden");
}

async function loadLoginStatus() {
  let loaded = true;
  try {
    state.login = await invoke("get_login_status");
  } catch (_) {
    loaded = false;
    state.login = { loggedIn: false, serverUrl: "", username: "", nickname: "" };
  }
  renderLoginStatus();
  return loaded;
}

function promptInitialLogin(loaded) {
  if (!loaded || state.login?.loggedIn) return;
  try {
    if (sessionStorage.getItem("keeper-login-prompted")) return;
    sessionStorage.setItem("keeper-login-prompted", "1");
  } catch (_) { /* Login remains available when browser storage is disabled. */ }
  openLoginModal();
}

async function autoSyncIfLoggedIn() {
  const s = state.login || {};
  if (!s.loggedIn) return;
  try {
    await invoke("sync_public_hosts");
    await loadHosts();
    await loadCertificates();
    updateMainView();
  } catch (_) {
    // Background sync is best-effort; the user can still sync manually.
  }
}

async function onSyncClick() {
  const s = state.login || {};
  if (!s.loggedIn) {
    openLoginModal();
    return;
  }
  syncBtnEl.disabled = true;
  syncBtnEl.textContent = "同步中…";
  syncBtnEl.title = "正在同步主机、隧道和证书…";
  try {
    await invoke("sync_hosts");
    await loadHosts();
    await loadTunnels();
    await loadCertificates();
    updateMainView();
    syncBtnEl.textContent = "已同步";
    syncBtnEl.title = `已同步 · ${new Date().toLocaleTimeString()}`;
  } catch (err) {
    syncBtnEl.textContent = "同步失败";
    syncBtnEl.title = String(err);
    uiAlert(`同步失败: ${err}`);
  } finally {
    syncBtnEl.disabled = false;
    setTimeout(() => {
      if (!syncBtnEl.disabled) {
        syncBtnEl.textContent = "同步";
        syncBtnEl.title = "立即同步主机和隧道";
      }
    }, 2000);
  }
}

async function onLogoutClick() {
  try {
    state.login = await invoke("logout");
    renderLoginStatus();
    closeLoginModal();
  } catch (err) {
    uiAlert(`退出失败: ${err}`);
  }
}

loginBtnEl.addEventListener("click", openLoginModal);
$("#cancel-login-btn").addEventListener("click", closeLoginModal);
syncBtnEl.addEventListener("click", onSyncClick);
logoutBtnEl.addEventListener("click", onLogoutClick);

loginFormEl.addEventListener("submit", async (e) => {
  e.preventDefault();
  const f = loginFormEl.elements;
  const serverUrl = f.server_url.value.trim();
  const username = f.username.value.trim();
  const password = f.password.value;
  loginStatusEl.textContent = "登录中…";
  loginStatusEl.classList.remove("hidden");
  try {
    state.login = await invoke("login", { serverUrl, username, password,code:f.code.value.trim(),uuid:f.captcha_uuid.value });
    renderLoginStatus();
    logoutBtnEl.classList.remove("hidden");
    loginStatusEl.textContent = "登录成功";
    await loadHosts();
    await loadTunnels();
    await loadCertificates();
    updateMainView();
    closeLoginModal();
  } catch (err) {
    loginStatusEl.textContent = `登录失败: ${err}`;
    await refreshLoginCaptcha();
    f.code.focus();
  }
});

// ---- helpers ----------------------------------------------------------------

function hostById(id) {
  return state.hosts.find((h) => h.id === id);
}

function tunnelById(id) {
  return state.tunnels.find((t) => t.id === id);
}

function certById(id) {
  return state.certificates.find((c) => c.id === id);
}

function certNameById(id) {
  const cert = certById(id);
  return cert ? cert.name : "Unknown";
}

// ---- data loading -----------------------------------------------------------

async function loadHosts() {
  state.hosts = await invoke("list_hosts");
  // Groups are collapsed by default; keep user's explicit expand/collapse state.
  const seen = new Set();
  for (const host of state.hosts) {
    const cat = (host.catalog || "").trim() || "未分组";
    if (seen.has(cat)) continue;
    seen.add(cat);
    if (!(cat in state.collapsedGroups)) {
      state.collapsedGroups[cat] = true;
    }
  }
  renderHostList();
}

async function loadTunnels() {
  state.tunnels = await invoke("list_tunnels");
  renderTunnelList();
}

async function loadCertificates() {
  state.certificates = await invoke("list_certificates");
  fillCertSelects();
  renderCertList();
}

async function loadProxy() {
  state.proxy = await invoke("get_proxy_status");
  renderProxy();
}

function proxyIsUsable(p) {
  return !!(p && p.enabled && p.reachable && (p.http || p.socks5));
}

/** Shared proxy for Host / Tunnel / other panels. Null if not usable. */
function currentProxy() {
  return proxyIsUsable(state.proxy) ? state.proxy : null;
}

function applyProxyStatus(status) {
  state.proxy = status;
  renderProxy();
}

function renderProxy() {
  const p = state.proxy || {
    mode: "",
    endpoint: "",
    enabled: false,
    running: false,
    reachable: false,
    http: false,
    socks5: false,
    message: "",
    lastCheckedAt: 0,
    host: "",
    port: 0,
  };
  const usable = proxyIsUsable(p);
  const mode = p.mode || "local";

  document.querySelectorAll('input[name="proxy_mode"]').forEach((r) => {
    r.checked = r.value === mode || (mode === "" && r.value === "local");
  });
  $("#proxy-option-local").classList.toggle("selected", mode === "local" || mode === "");
  $("#proxy-option-existing").classList.toggle("selected", mode === "existing");

  if (p.port) {
    if (mode === "local") {
      $("#proxy-local-port").value = p.port;
    }
    if (mode === "existing") {
      $("#proxy-exist-host").value = p.host || "127.0.0.1";
      $("#proxy-exist-port").value = p.port;
    }
  }

  const proto = [p.http ? "HTTP" : null, p.socks5 ? "SOCKS5" : null].filter(Boolean).join(" + ") || "—";
  const endpoint = p.endpoint || "未启用";
  const statusText = usable ? "可用" : p.enabled || p.running ? "不可用" : "未启用";

  const statusEl = $("#proxy-status");
  statusEl.textContent = statusText;
  statusEl.className = "status " + (usable ? "on" : "off");
  $("#proxy-endpoint-label").textContent = p.enabled || p.running ? endpoint : "未启用";
  $("#proxy-info-endpoint").textContent = p.endpoint || "—";
  $("#proxy-info-proto").textContent = proto;
  $("#proxy-info-checked").textContent = p.lastCheckedAt
    ? new Date(p.lastCheckedAt * 1000).toLocaleString()
    : "—";
  $("#proxy-info-message").textContent = p.message || "—";
  $("#proxy-side-endpoint").textContent = p.endpoint || "未启用";
  $("#proxy-side-proto").textContent = usable
    ? `${proto} · 其它面板可使用`
    : "其它面板可读取此状态";

  const ind = $("#proxy-indicator");
  const indText = $("#proxy-indicator-text");
  const indDot = $("#proxy-indicator-dot");
  ind.classList.toggle("on", usable);
  indDot.className = "status-dot " + (usable ? "on" : "off");
  indText.textContent = usable ? `代理 ${endpoint}` : "代理未启用";
  ind.title = p.message || "Current proxy (shared across panels)";

  $("#proxy-stop-btn").disabled = !(p.enabled || p.running);

  const live = currentProxy();
  const hint = live ? `代理 ${live.endpoint} · ${proto}` : "";
  ["#host-proxy-hint", "#tunnel-proxy-hint"].forEach((sel) => {
    const el = $(sel);
    if (!el) return;
    el.textContent = hint;
    el.classList.toggle("hidden", !usable);
  });
  updateInjectUI();
  updateUpdateBtnAlign();
}

// ---- rendering --------------------------------------------------------------

function makeEmptyItem(text) {
  const li = document.createElement("li");
  li.className = "list-empty";
  li.textContent = text;
  return li;
}

function replaceListChildren(el, nodes) {
  const frag = document.createDocumentFragment();
  for (const node of nodes) frag.appendChild(node);
  el.replaceChildren(frag);
}

const REPO_ICON_DIR =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg>';
const REPO_ICON_FILE =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6"/></svg>';

function makeItem({ selected, name, sub, active, onClick, actions, onContextMenu }) {
  const li = document.createElement("li");
  li.className = "item" + (selected ? " selected" : "");

  if (onContextMenu) {
    li.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      e.stopPropagation();
      onContextMenu(e);
    });
  }

  const wrap = document.createElement("div");
  wrap.className = "item-wrap";

  const btn = document.createElement("button");
  btn.className = "item-btn";
  btn.type = "button";

  const info = document.createElement("div");
  info.className = "item-info";

  const nameEl = document.createElement("span");
  nameEl.className = "item-name";
  nameEl.textContent = name;

  const subEl = document.createElement("span");
  subEl.className = "item-sub";
  subEl.textContent = sub;

  info.append(nameEl, subEl);
  btn.appendChild(info);

  if (active !== undefined) {
    const dot = document.createElement("span");
    dot.className = "status-dot " + (active ? "on" : "off");
    btn.appendChild(dot);
  }

  btn.addEventListener("click", onClick);
  wrap.appendChild(btn);

  if (actions && actions.length) {
    const actionWrap = document.createElement("div");
    actionWrap.className = "item-actions";
    for (const action of actions) {
      const ab = document.createElement("button");
      ab.className = "item-action" + (action.danger ? " danger" : "");
      ab.type = "button";
      ab.title = action.title;
      ab.innerHTML = action.icon;
      if (action.menu) {
        ab.setAttribute("aria-haspopup", "menu");
        ab.setAttribute("aria-expanded", "false");
        if (action.controls) ab.setAttribute("aria-controls", action.controls);
      }
      ab.addEventListener("click", (e) => {
        e.stopPropagation();
        action.onClick(e, ab);
      });
      actionWrap.appendChild(ab);
    }
    wrap.appendChild(actionWrap);
  }

  li.appendChild(wrap);
  return li;
}

function toggleGroup(cat) {
  state.collapsedGroups[cat] = !state.collapsedGroups[cat];
  renderHostList();
}

function renderHostList() {
  hostListEl.textContent = "";
  if (state.hosts.length === 0) {
    hostListEl.appendChild(makeEmptyItem("暂无主机"));
    return;
  }
  const q = (state.searchHosts || "").trim().toLowerCase();
  const hosts = q
    ? state.hosts.filter((h) =>
        [h.name, h.hostname, h.username, h.catalog]
          .filter(Boolean)
          .some((v) => String(v).toLowerCase().includes(q))
      )
    : state.hosts;
  if (hosts.length === 0) {
    hostListEl.appendChild(makeEmptyItem("无匹配主机"));
    return;
  }
  const groups = new Map();
  for (const host of hosts) {
    const cat = (host.catalog || "").trim() || "未分组";
    if (!groups.has(cat)) groups.set(cat, []);
    groups.get(cat).push(host);
  }
  // list_hosts returns catalogs in their persisted definition order. Map keeps
  // that insertion order, so newly defined groups stay at the end.
  for (const [cat, hosts] of groups) {
    const collapsed = !!state.collapsedGroups[cat];

    const header = document.createElement("li");
    header.className = "list-group-item";

    const btn = document.createElement("button");
    btn.className = "list-group" + (collapsed ? " collapsed" : "");
    btn.type = "button";
    btn.title = collapsed ? "展开分组" : "收缩分组";

    const caret = document.createElement("span");
    caret.className = "group-caret";
    caret.innerHTML =
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 9l6 6 6-6"/></svg>';

    const label = document.createElement("span");
    label.className = "group-label";
    label.textContent = cat;

    const count = document.createElement("span");
    count.className = "group-count";
    count.textContent = hosts.length;

    btn.append(caret, label, count);
    btn.addEventListener("click", () => toggleGroup(cat));
    header.appendChild(btn);
    hostListEl.appendChild(header);

    if (collapsed) continue;

    hosts.sort((a, b) => (a.name || "").localeCompare(b.name || "", "zh"));
    for (const host of hosts) {
      hostListEl.appendChild(
        makeItem({
          selected: host.id === state.selectedHostId,
          name: host.name,
          sub: `${host.username}@${host.hostname}:${host.port}${host.is_public ? " · 公共" : ""}`,
          active: !!state.termId && host.id === state.connectedHostId,
          onClick: () => selectHost(host.id),
          onContextMenu: (e) => openHostContextMenu(e, host.id),
        })
      );
    }
  }
}

function renderTunnelList() {
  hideTunnelMoreMenu();
  tunnelListEl.textContent = "";
  if (state.tunnels.length === 0) {
    tunnelListEl.appendChild(makeEmptyItem("暂无本地隧道"));
    return;
  }
  for (const t of state.tunnels) {
    const isWebSocket = t.tunnelType === "websocket";
    const isRemoteWebSocket = isWebSocket && t.direction === "remote";
    tunnelListEl.appendChild(
      makeItem({
        selected: t.id === state.selectedTunnelId,
        name: t.diagnostic?.phase === "error" ? `${t.name} · 连接错误` : t.name,
        sub: isWebSocket
          ? `WEBSOCKET ${isRemoteWebSocket ? "Remote " : ""}${isRemoteWebSocket ? t.remoteHost : t.localHost}:${t.localPort}`
          : t.direction === "remote"
          ? `Remote ${t.remoteHost}:${t.localPort} ← ${t.localHost}:${t.remotePort}`
          : `Local ${t.localHost}:${t.localPort} → ${t.remoteHost}:${t.remotePort}`,
        active: t.active,
        onClick: () => selectTunnel(t.id),
        actions: [{
          title: "更多",
          icon: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="12" cy="5" r="2"/><circle cx="12" cy="12" r="2"/><circle cx="12" cy="19" r="2"/></svg>',
          menu: true,
          controls: "tunnel-more-menu",
          onClick: (_e, button) => openTunnelListMenu(t.id, button),
        }],
      })
    );
  }
}

function renderCertList() {
  hideCertMoreMenu();
  certListEl.textContent = "";
  if (state.certificates.length === 0) {
    certListEl.appendChild(makeEmptyItem("暂无本地证书"));
    return;
  }
  for (const cert of state.certificates) {
    certListEl.appendChild(
      makeItem({
        selected: cert.id === state.selectedCertId,
        name: cert.name,
        sub: "ed25519",
        onClick: () => selectCert(cert.id),
        actions: [{
          title: "更多",
          icon: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="12" cy="5" r="2"/><circle cx="12" cy="12" r="2"/><circle cx="12" cy="19" r="2"/></svg>',
          menu: true,
          controls: "cert-more-menu",
          onClick: (_e, button) => openCertListMenu(cert.id, button),
        }],
      })
    );
  }
}

function updateMainView() {
  hostViewEl.classList.add("hidden");
  tunnelViewEl.classList.add("hidden");
  certViewEl.classList.add("hidden");
  proxyViewEl.classList.add("hidden");
  repoViewEl.classList.add("hidden");
  emptyStateEl.classList.add("hidden");

  if (state.section === "hosts") {
    if (state.selectedHostId && hostById(state.selectedHostId)) {
      hostViewEl.classList.remove("hidden");
      return;
    }
    emptyTitleEl.textContent = "未选择主机";
    emptySubEl.textContent = "在左侧选择一台主机，或添加一台新主机。";
  } else if (state.section === "tunnels") {
    if (state.selectedTunnelId && tunnelById(state.selectedTunnelId)) {
      tunnelViewEl.classList.remove("hidden");
      return;
    }
    emptyTitleEl.textContent = "未选择本地隧道";
    emptySubEl.textContent = "在左侧选择一条隧道，或添加一条新隧道。";
  } else if (state.section === "certificates") {
    if (state.selectedCertId && certById(state.selectedCertId)) {
      certViewEl.classList.remove("hidden");
      return;
    }
    emptyTitleEl.textContent = "未选择本地证书";
    emptySubEl.textContent = "在左侧选择一张证书，或添加一张新证书。";
  } else if (state.section === "proxy") {
    proxyViewEl.classList.remove("hidden");
    return;
  } else if (state.section === "repo") {
    repoViewEl.classList.remove("hidden");
    return;
  }
  emptyStateEl.classList.remove("hidden");
  applySidebarVisibility();
}

function preferredHostListCollapsed() {
  try {
    return localStorage.getItem(HOST_LIST_COLLAPSED_KEY) === "1";
  } catch (_) {
    return false;
  }
}

function applySidebarVisibility() {
  const hostOpen =
    state.section === "hosts" &&
    !!state.selectedHostId &&
    !!hostById(state.selectedHostId);
  const collapsed = hostOpen && preferredHostListCollapsed();
  const body = document.querySelector(".app-body");
  if (body) body.classList.toggle("sidebar-collapsed", collapsed);
  if (hostListToggleEl) {
    hostListToggleEl.setAttribute("aria-expanded", collapsed ? "false" : "true");
    const label = collapsed ? "显示主机列表" : "隐藏主机列表";
    hostListToggleEl.title = label;
    hostListToggleEl.setAttribute("aria-label", label);
  }
  if (fitAddon && terminalEl && terminalEl.offsetWidth > 0 && terminalEl.offsetHeight > 0) {
    requestAnimationFrame(() => {
      try {
        fitAddon.fit();
      } catch (_) {}
    });
  }
}

function toggleHostList() {
  const next = !preferredHostListCollapsed();
  try {
    localStorage.setItem(HOST_LIST_COLLAPSED_KEY, next ? "1" : "0");
  } catch (_) {}
  applySidebarVisibility();
}

// ---- selection --------------------------------------------------------------

async function selectHost(id) {
  const host = hostById(id);
  if (!host) return;

  if (state.termId) {
    await disconnectTerminal();
  } else {
    term.reset();
    updateTerminalUI();
  }
  hideClusterFrame();
  hideHostMoreMenu();

  state.selectedHostId = id;
  hostNameEl.textContent = host.name;
  hostConnEl.textContent = `${host.username}@${host.hostname}:${host.port}`;
  if (!state.hostSyncing) hideHostSyncProgress();
  renderHostList();
  updateMainView();
  updateInjectUI();
  renderClusterMgrBtn();
  applySidebarVisibility();
}

function selectTunnel(id) {
  const t = tunnelById(id);
  if (!t) return;
  state.selectedTunnelId = id;
  renderTunnelList();
  renderTunnelDetail();
  updateMainView();
}

function renderTunnelDetail() {
  const t = tunnelById(state.selectedTunnelId);
  if (!t) return;
  tunnelNameEl.textContent = t.name;
  tunnelStatusEl.textContent = t.diagnostic?.phase === "error" ? "连接错误" : t.active ? "监听中" : "未连接";
  tunnelStatusEl.className = "status " + (t.diagnostic?.phase === "error" ? "tunnel-error" : t.active ? "on" : "off");
  const isWebSocket = t.tunnelType === "websocket";
  const reverse = t.direction === "remote";
  tLocalLabelEl.textContent = reverse ? "Remote listen" : "Local listen";
  tRemoteLabelEl.textContent = isWebSocket ? "WebSocket endpoint" : (reverse ? "Local target" : "Remote target");
  tLocalEl.textContent = `${reverse ? t.remoteHost : t.localHost}:${t.localPort}`;
  tRemoteEl.textContent = isWebSocket ? t.websocketUrl : `${reverse ? t.localHost : t.remoteHost}:${t.remotePort}`;
  tSshEl.textContent = isWebSocket
    ? reverse ? `${t.username}@${t.sshHost}:${t.sshPort}` : "WEBSOCKET → SSH :22"
    : `${t.username}@${t.sshHost}:${t.sshPort}`;
  tAuthEl.textContent =
    t.auth.method === "certificate"
      ? `Certificate · ${certNameById(t.auth.certificateId)}`
      : "Password";
  const diagnostic = t.diagnostic;
  const diagnosticBox = $("#tunnel-diagnostic");
  diagnosticBox.hidden = !diagnostic;
  diagnosticBox.classList.toggle("error", diagnostic?.phase === "error");
  const phaseNames = { starting: "启动中", listening: "监听已建立", connecting: "WSS 连接中", connected: "WSS 握手成功", forwarding: "转发正常", closed: "连接已结束", stopped: "监听已停止", error: "连接错误" };
  $("#tunnel-diagnostic-title").textContent = phaseNames[diagnostic?.phase] || "最近连接状态";
  $("#tunnel-diagnostic-message").textContent = diagnostic?.message || "";
  $("#tunnel-diagnostic-time").textContent = diagnostic?.updatedAt || "";
  toggleTunnelBtnEl.textContent = t.active ? "Disconnect" : "Connect";
  toggleTunnelBtnEl.className = "btn " + (t.active ? "danger" : "primary");
}

function selectCert(id) {
  const cert = certById(id);
  if (!cert) return;
  state.selectedCertId = id;
  certNameEl.textContent = cert.name;
  cKeypathEl.textContent = cert.privateKeyPath;
  cPubkeyEl.textContent = cert.publicKey;
  renderCertList();
  updateMainView();
}

// ---- sections ---------------------------------------------------------------

function switchSection(section) {
  hideAllMoreMenus();
  state.section = section;
  document.querySelector(".app-body")?.classList.toggle("tunnel-sidebar-wide", section === "tunnels");
  $("#nav-hosts").classList.toggle("active", section === "hosts");
  $("#nav-repo").classList.toggle("active", section === "repo");
  $("#nav-proxy").classList.toggle("active", section === "proxy");
  $("#nav-certificates").classList.toggle("active", section === "certificates");
  $("#nav-tunnels").classList.toggle("active", section === "tunnels");
  hostSearchBoxEl.classList.toggle("hidden", section !== "hosts");
  hostListEl.classList.toggle("hidden", section !== "hosts");
  tunnelListEl.classList.toggle("hidden", section !== "tunnels");
  certListEl.classList.toggle("hidden", section !== "certificates");
  setListEl.classList.toggle("hidden", section !== "repo");
  proxySidebarEl.classList.toggle("hidden", section !== "proxy");
  sidebarAddRowEl.classList.toggle("hidden", section === "proxy");
  addBtnEl.textContent =
    section === "hosts"
      ? "+ 添加主机"
      : section === "tunnels"
        ? "+ 添加本地隧道"
        : section === "repo"
          ? "+ 添加软件集"
          : "+ 添加本地证书";
  updateSyncBtn();
  updateMainView();
  applySidebarVisibility();
  if (section === "repo") {
    enterRepo();
  }
}

// ---- software repository ----------------------------------------------------

function repoPathDisplay() {
  return "/" + (state.repoPath || "").replace(/^\/+|\/+$/g, "");
}

function formatSize(n) {
  if (!n) return "";
  return formatBytes(n);
}

function formatBytes(n) {
  const v = Number(n) || 0;
  if (v < 1024) return `${v} B`;
  if (v < 1024 * 1024) return `${(v / 1024).toFixed(1)} KB`;
  if (v < 1024 * 1024 * 1024) return `${(v / 1024 / 1024).toFixed(1)} MB`;
  return `${(v / 1024 / 1024 / 1024).toFixed(1)} GB`;
}

function selectedSoftwareSet() {
  const name = state.selectedSetName || (state.repoStatus && state.repoStatus.setName) || "";
  return (state.softwareSets || []).find((s) => s.name === name) || null;
}

async function loadSoftwareSets() {
  state.softwareSets = (await invoke("list_software_sets")) || [];
  if (!state.selectedSetName) {
    const current = (state.repoStatus && state.repoStatus.setName) || "";
    state.selectedSetName =
      current || (state.softwareSets[0] && state.softwareSets[0].name) || "np4";
  }
}

function setKindLabel(kind) {
  return kind === "drive" ? "网盘" : kind === "git" ? "Git" : "Manifest";
}

function setListSub(set) {
  const kind = setKindLabel(set.kind);
  return set.cloned ? `${kind} · 已同步` : `${kind} · 未同步`;
}

function renderSetList() {
  const sets = state.softwareSets || [];
  const items = [...setListEl.children];
  const canReuse =
    sets.length > 0 &&
    items.length === sets.length &&
    items.every((li, i) => li.dataset.setName === sets[i].name);
  if (canReuse) {
    for (let i = 0; i < sets.length; i++) {
      const set = sets[i];
      const li = items[i];
      li.classList.toggle("selected", set.name === state.selectedSetName);
      const sub = li.querySelector(".item-sub");
      const next = setListSub(set);
      if (sub && sub.textContent !== next) sub.textContent = next;
    }
    return;
  }
  if (!sets.length) {
    replaceListChildren(setListEl, [makeEmptyItem("暂无软件集")]);
    return;
  }
  const nodes = sets.map((set) => {
    const li = makeItem({
      selected: set.name === state.selectedSetName,
      name: set.name,
      sub: setListSub(set),
      onClick: () => selectSoftwareSet(set.name),
      onContextMenu: (e) => openSetContextMenu(e, set.name),
    });
    li.dataset.setName = set.name;
    return li;
  });
  replaceListChildren(setListEl, nodes);
}

async function loadRepoStatus() {
  state.repoStatus = await invoke("repo_status");
  if (state.repoStatus && state.repoStatus.setName) {
    state.selectedSetName = state.repoStatus.setName;
  }
}

function hideRepoProgress() {
  repoProgressEl.classList.add("hidden");
  repoProgressBarEl.style.width = "0%";
  repoProgressPctEl.textContent = "0%";
  repoProgressLabelEl.textContent = "同步中";
  repoProgressDetailEl.textContent = "";
}

function repoProgressActionLabel(action) {
  return {
    download: "下载",
    skip: "跳过",
    fail: "失败",
    "git-clone": "索引克隆",
    "git-lfs": "大文件下载",
    "git-fetch": "拉取",
    git: "Git",
    manifest: "获取清单",
    cleanup: "清理文件",
    verify: "完整性检查",
    "fingerprint-scan": "扫描文件",
    "fingerprint-hash": "计算指纹",
    fingerprint: "核对指纹",
    "fingerprint-save": "保存指纹库",
    finalize: "收尾",
    refresh: "刷新状态",
    browse: "读取目录",
    complete: "完成",
  }[action] || action || "同步";
}

function renderRepoProgress(p) {
  repoProgressEl.classList.remove("hidden");
  const current = p.current || 0;
  const total = p.total || 0;
  const overallDone = Number(p.overallDone) || 0;
  const overallTotal = Number(p.overallTotal) || 0;
  const bytesDone = Number(p.bytesDone) || 0;
  const bytesTotal = Number(p.bytesTotal) || 0;
  let pct = 0;
  if (overallTotal > 0) {
    pct = Math.min(100, (overallDone / overallTotal) * 100);
  } else if (total > 0) {
    pct = Math.min(100, (current / total) * 100);
  }
  const git =
    p.action === "git" || p.action === "git-clone" || p.action === "git-fetch" || p.action === "git-lfs";
  const action = repoProgressActionLabel(p.action);
  const finishing = [
    "manifest",
    "cleanup",
    "verify",
    "fingerprint-scan",
    "fingerprint-hash",
    "fingerprint",
    "fingerprint-save",
    "finalize",
    "refresh",
    "browse",
    "complete",
  ].includes(p.action);
  repoProgressLabelEl.textContent = git
    ? `Git ${action}中`
    : finishing
      ? `同步中 · ${action}`
    : total > 0
      ? `同步中 ${current}/${total} · ${action}`
      : `同步中 · ${action}`;
  repoProgressPctEl.textContent = `${pct.toFixed(pct >= 10 ? 0 : 1)}%`;
  repoProgressBarEl.style.width = `${pct}%`;
  const filePart = p.file || "";
  const sizePart =
    (p.action === "download" || git) && (bytesDone > 0 || bytesTotal > 0)
      ? bytesTotal
        ? `${formatBytes(bytesDone)} / ${formatBytes(bytesTotal)}`
        : formatBytes(bytesDone)
      : "";
  repoProgressDetailEl.textContent = [filePart, sizePart].filter(Boolean).join(" · ");
}

function renderRepoStatus() {
  const s = state.repoStatus || {
    cloned: false,
    localPath: "",
    setName: state.selectedSetName || "",
    totalFiles: 0,
    downloaded: 0,
    skipped: 0,
    failed: 0,
    error: "",
  };
  const set = selectedSoftwareSet();
  const setName = s.setName || state.selectedSetName || "软件仓库";
  const kind = (set && set.kind) || s.kind || "manifest";
  repoSetTitleEl.textContent = setName;
  repoCloneUpdateBtnEl.textContent = state.repoSyncing ? "拉取中…" : state.repoRefreshing ? "刷新中…" : "拉取资源";
  repoCloneUpdateBtnEl.disabled = state.repoSyncing || state.repoRefreshing || !setName;
  repoPathEl.textContent = s.localPath || "同步后自动填充";
  repoPathEl.title = s.localPath || "";
  repoOpenPathBtnEl.disabled = !s.localPath;
  repoOpenPathBtnEl.title = s.localPath
    ? `在文件管理器中打开 ${s.localPath}`
    : "本地路径尚未生成";
  const gitUrl = (set && set.gitUrl) || s.gitUrl || "";
  if (state.repoSyncing) {
    repoStatusLineEl.className = "conn";
  } else if (s.cloned) {
    if (kind === "git") {
      const ref = [s.branch || (set && set.branch), s.commit || (set && set.commit)]
        .filter(Boolean)
        .join(" · ");
      let text = ref ? `Git 已同步 · ${ref}` : "Git 已同步";
      if (gitUrl) text += ` · ${gitUrl}`;
      repoStatusLineEl.textContent = text;
    } else {
      const extra =
        s.totalFiles > 0
          ? ` · ${s.totalFiles} 文件 · 下载 ${s.downloaded} · 跳过 ${s.skipped}` +
            (s.failed ? ` · 失败 ${s.failed}` : "")
          : "";
      repoStatusLineEl.textContent = `${kind === "drive" ? "网盘" : "Manifest"} 已同步${extra}`;
    }
    repoStatusLineEl.className = "conn";
  } else {
    repoStatusLineEl.textContent =
      kind === "git"
        ? gitUrl
          ? `Git 未同步 · ${gitUrl}`
          : "Git 未同步"
        : kind === "drive" ? `网盘未同步 · ${gitUrl}` : "Manifest 未同步";
    repoStatusLineEl.className = "conn";
  }
  repoStatusLineEl.title = repoStatusLineEl.textContent;
  repoUpBtnEl.disabled = state.repoSyncing || !s.cloned || !state.repoPath;
}

async function enterRepo() {
  await loadSoftwareSets();
  await loadRepoStatus();
  renderSetList();
  renderRepoStatus();
  if (!state.repoSyncing) hideRepoProgress();
  if (state.repoStatus && state.repoStatus.cloned) {
    await loadRepoDir();
  } else {
    state.repoPath = "";
    showRepoUnsynced();
  }
}

async function openRepoLocalPath() {
  const path = state.repoStatus && state.repoStatus.localPath;
  if (!path) return;
  try {
    await invoke("open_local_path", { path });
  } catch (err) {
    uiAlert(`无法打开本地路径: ${err}`);
  }
}

function resetRepoFilePanel(title) {
  repoFileTitleEl.textContent = title;
  if (repoFileContentEl.firstChild) repoFileContentEl.replaceChildren();
}

function showRepoUnsynced() {
  repoCurrentPathEl.textContent = "/";
  replaceListChildren(repoTreeEl, [makeEmptyItem("尚未同步")]);
  resetRepoFilePanel("同步软件集后可浏览目录和内容");
}

async function selectSoftwareSet(name) {
  if (!name || name === state.selectedSetName) return;
  const prev = state.selectedSetName;
  state.selectedSetName = name;
  renderSetList();
  try {
    state.repoStatus = await invoke("select_software_set", { setName: name });
    state.selectedSetName = name;
    state.repoPath = "";
    renderSetList();
    renderRepoStatus();
    if (state.repoStatus && state.repoStatus.cloned) {
      const ok = await loadRepoDir();
      if (ok) resetRepoFilePanel("选择文件查看内容");
    } else {
      showRepoUnsynced();
    }
  } catch (err) {
    state.selectedSetName = prev;
    renderSetList();
    uiAlert(`Error: ${err}`);
  }
}

function selectedSetKind() {
  const set = selectedSoftwareSet();
  return (set && set.kind) || (state.repoStatus && state.repoStatus.kind) || "manifest";
}

function updateSetModalKindFields() {
  const kind = (setFormEl.elements.kind.value || "manifest");
  const git = kind === "git", drive = kind === "drive";
  $("#set-git-fields").classList.toggle("hidden", !git && !drive);
  $("#set-manifest-hint").classList.toggle("hidden", git || drive);
  $("#set-source-url-label").textContent = drive ? "网盘地址" : "Git 地址";
  $("#set-source-directory-label").textContent = drive ? "目录 ID" : "分支";
  $("#set-source-key-label").textContent = drive ? "读取 key" : "密码 / Token";
  $("#set-source-user").classList.toggle("hidden", drive);
  $("#set-source-hint").textContent = drive ? "从网盘只读同步，支持断点续传和完整摘要校验；留空使用程序默认连接。" : "公开仓库可只填地址；私有仓库再填用户名和 Token。";
  setFormEl.elements.git_url.placeholder = drive ? "https://soft.cangling.cn:22002" : "https://example.com/org/repo.git";
  setFormEl.elements.git_branch.placeholder = drive ? "默认 cangling-repo 网盘目录 ID" : "缺省为仓库默认分支";
  setFormEl.elements.git_url.required = git;
}

function closeSetModal() {
  setModalEl.classList.add("hidden");
  state.editingSetName = null;
}

function openSetModal(set) {
  state.editingSetName = set ? set.name : null;
  setModalTitleEl.textContent = set ? "编辑软件集" : "添加软件集";
  const f = setFormEl.elements;
  f.name.value = set ? set.name : "";
  f.name.readOnly = !!set;
  const kind = set && ["git", "drive"].includes(set.kind) ? set.kind : "manifest";
  setFormEl.querySelectorAll('input[name="kind"]').forEach((radio) => {
    radio.checked = radio.value === kind;
    radio.disabled = !!set;
  });
  f.git_url.value = set ? set.gitUrl || "" : "";
  f.git_branch.value = set ? set.gitBranch || "" : "";
  f.git_username.value = set ? set.gitUsername || "" : "";
  f.git_token.value = set ? set.gitToken || "" : "";
  updateSetModalKindFields();
  setModalEl.classList.remove("hidden");
  f.name.focus();
}

async function onAddSoftwareSet() {
  openSetModal(null);
}

function onEditSoftwareSet(name) {
  const setName = name || state.contextSetName || state.selectedSetName;
  const set = (state.softwareSets || []).find((s) => s.name === setName);
  if (!set) {
    uiAlert("请先选择软件集");
    return;
  }
  openSetModal(set);
}

async function onDeleteSoftwareSet(name) {
  const setName = name || state.contextSetName || (selectedSoftwareSet() && selectedSoftwareSet().name) || state.selectedSetName;
  if (!setName) return;
  const ok = await uiConfirm(`删除软件集 ${setName}？本地已下载的文件也会一并删除。`, "删除软件集");
  if (!ok) return;
  try {
    state.softwareSets = (await invoke("remove_software_set", { setName })) || [];
    state.selectedSetName = "";
    state.repoPath = "";
    await enterRepo();
  } catch (err) {
    uiAlert(`Error: ${err}`);
  }
}

async function loadRepoDir() {
  if (!state.repoStatus || !state.repoStatus.cloned) return false;
  try {
    const entries = await invoke("list_repo_files", { path: state.repoPath });
    renderRepoTree(entries);
    repoCurrentPathEl.textContent = repoPathDisplay();
    repoUpBtnEl.disabled = !state.repoPath;
    return true;
  } catch (err) {
    repoCurrentPathEl.textContent = repoPathDisplay();
    replaceListChildren(repoTreeEl, [makeEmptyItem(`加载失败: ${err}`)]);
    resetRepoFilePanel(`加载失败: ${err}`);
    return false;
  }
}

function renderRepoTree(entries) {
  if (!entries.length) {
    replaceListChildren(repoTreeEl, [makeEmptyItem("空目录")]);
    return;
  }
  const nodes = entries.map((entry) => {
    const li = document.createElement("li");
    const btn = document.createElement("button");
    btn.className = "repo-item";
    btn.type = "button";
    btn.title = entry.path;

    const icon = document.createElement("span");
    icon.className = "repo-item-icon";
    icon.innerHTML = entry.isDir ? REPO_ICON_DIR : REPO_ICON_FILE;

    const name = document.createElement("span");
    name.className = "repo-item-name";
    name.textContent = entry.name;

    const size = document.createElement("span");
    size.className = "repo-item-size";
    size.textContent = entry.isDir ? "" : formatSize(entry.size);

    btn.append(icon, name, size);
    btn.addEventListener("click", () => {
      if (entry.isDir) {
        state.repoPath = entry.path;
        loadRepoDir();
      } else {
        openRepoFile(entry.path);
      }
    });
    li.appendChild(btn);
    return li;
  });
  replaceListChildren(repoTreeEl, nodes);
}

async function openRepoFile(path) {
  try {
    const file = await invoke("read_repo_file", { path });
    repoFileTitleEl.textContent = `/${file.path} · ${formatSize(file.size)}`;
    repoFileContentEl.textContent = file.content;
  } catch (err) {
    repoFileTitleEl.textContent = `/${path}`;
    repoFileContentEl.textContent = `无法预览: ${err}`;
  }
}

function repoUp() {
  if (!state.repoPath) return;
  const parts = state.repoPath.split("/").filter(Boolean);
  parts.pop();
  state.repoPath = parts.join("/");
  loadRepoDir();
}

async function onRepoCloneUpdateClick() {
  if (state.repoSyncing || state.repoRefreshing) return;
  const setName = state.selectedSetName || (state.repoStatus && state.repoStatus.setName) || "";
  if (!setName) {
    uiAlert("请先选择软件集");
    return;
  }
  const kind = selectedSetKind();
  if (kind === "manifest" && (!state.login || !state.login.serverUrl)) {
    uiAlert("请先登录维护中心，以便获取服务器地址");
    return;
  }
  state.repoSyncing = true;
  renderRepoProgress({
    current: 0,
    total: 0,
    file: "",
    action: "download",
    bytesDone: 0,
    bytesTotal: 0,
    overallDone: 0,
    overallTotal: 0,
  });
  renderRepoStatus();
  try {
    state.repoStatus = await invoke("sync_software_set", { setName });
    // Transfer and integrity verification have ended. Do not keep the progress
    // panel open while refreshing the sidebar and local directory listing.
    state.repoSyncing = false;
    state.repoRefreshing = true;
    hideRepoProgress();
    renderRepoStatus();
    state.selectedSetName = setName;
    state.repoPath = "";
    await loadSoftwareSets();
    renderSetList();
    renderRepoStatus();
    if (state.repoStatus.cloned) {
      await loadRepoDir();
    } else {
      showRepoUnsynced();
    }
    if (state.repoStatus.error) {
      uiAlert(`部分文件同步失败: ${state.repoStatus.error}`);
    }
  } catch (err) {
    state.repoSyncing = false;
    state.repoRefreshing = true;
    hideRepoProgress();
    renderRepoStatus();
    uiAlert(`Error: ${err}`);
    await loadSoftwareSets();
    await loadRepoStatus();
    renderSetList();
    renderRepoStatus();
    if (state.repoStatus && state.repoStatus.cloned) {
      await loadRepoDir();
    } else {
      showRepoUnsynced();
    }
  } finally {
    state.repoSyncing = false;
    state.repoRefreshing = false;
    hideRepoProgress();
    renderRepoStatus();
  }
}

// ---- certificate dropdown ---------------------------------------------------

function fillCertSelects() {
  [hostFormEl, tunnelFormEl].forEach((form) => {
    const select = form.elements.certificate_id;
    if (!select) return;
    const current = select.value;
    select.textContent = "";
    for (const cert of state.certificates) {
      const opt = document.createElement("option");
      opt.value = cert.id;
      opt.textContent = cert.name;
      select.appendChild(opt);
    }
    if (state.certificates.some((c) => c.id === current)) {
      select.value = current;
    }
  });
}

// ---- modals -----------------------------------------------------------------

function openHostModal(host) {
  state.editingHostId = host ? host.id : null;
  hostModalTitleEl.textContent = host ? "编辑主机" : "添加主机";
  fillCertSelects();

  const f = hostFormEl.elements;
  f.name.value = host ? host.name : "";
  f.catalog.value = host ? host.catalog || "" : "";
  f.hostname.value = host ? host.hostname : "";
  f.port.value = host ? host.port : 22;
  f.update_port.value = host ? host.update_port || 5400 : 5400;
  f.username.value = host ? host.username : "";
  f.inject_remote_port.value = host ? hostInjectRemotePort(host) : 7890;
  f.is_public.checked = host ? !!host.is_public : false;
  f.is_public.disabled = false;

  if (host && host.auth && host.auth.method === "certificate") {
    f.auth_method.value = "certificate";
    f.certificate_id.value = host.auth.certificateId;
    f.password.value = "";
  } else {
    f.auth_method.value = "password";
    f.certificate_id.value = "";
    f.password.value = host && host.auth ? host.auth.password : "";
  }

  updateHostAuthFields();
  hostModalEl.classList.remove("hidden");
  f.name.focus();
}

function openCopyHostModal(host) {
  if (!host) return;
  state.editingHostId = null;
  hostModalTitleEl.textContent = "复制主机";
  fillCertSelects();

  const f = hostFormEl.elements;
  f.name.value = `${host.name} 副本`;
  f.catalog.value = host.catalog || "";
  f.hostname.value = host.hostname;
  f.port.value = host.port;
  f.update_port.value = host.update_port || 5400;
  f.username.value = host.username;
  f.inject_remote_port.value = hostInjectRemotePort(host);
  f.is_public.checked = false;
  f.is_public.disabled = false;

  if (host.auth && host.auth.method === "certificate") {
    f.auth_method.value = "certificate";
    f.certificate_id.value = host.auth.certificateId;
    f.password.value = "";
  } else {
    f.auth_method.value = "password";
    f.certificate_id.value = "";
    f.password.value = host && host.auth ? host.auth.password : "";
  }

  updateHostAuthFields();
  hostModalEl.classList.remove("hidden");
  f.name.focus();
  f.name.select();
}

function closeHostModal() {
  hostModalEl.classList.add("hidden");
}

function openTunnelModal(tunnel) {
  state.editingTunnelId = tunnel ? tunnel.id : null;
  tunnelModalTitleEl.textContent = tunnel ? "编辑本地隧道" : "添加本地隧道";
  fillCertSelects();

  const f = tunnelFormEl.elements;
  f.name.value = tunnel ? tunnel.name : "";
  f.tunnel_type.value = tunnel ? tunnel.tunnelType || "ssh" : "ssh";
  f.websocket_url.value = tunnel ? tunnel.websocketUrl || "" : "";
  const websocketRemote = Boolean(tunnel && tunnel.tunnelType === "websocket" && tunnel.direction === "remote");
  $("#websocket-listen-mode").value = websocketRemote ? "remote" : "local";
  f.direction.value = tunnel ? tunnel.direction || "local" : "local";
  f.local_host.value = websocketRemote
    ? tunnel.remoteHost || "127.0.0.1"
    : tunnel ? tunnel.localHost || "127.0.0.1" : "127.0.0.1";
  f.local_port.value = tunnel ? tunnel.localPort : "";
  f.remote_host.value = tunnel ? tunnel.remoteHost : "";
  f.remote_port.value = tunnel ? tunnel.remotePort : "";
  f.ssh_host.value = tunnel ? tunnel.sshHost : "";
  f.ssh_port.value = tunnel ? tunnel.sshPort : 22;
  f.username.value = tunnel ? tunnel.username : "";
  f.websocket_ssh_host.value = websocketRemote ? tunnel.sshHost : "";
  f.websocket_ssh_port.value = websocketRemote ? tunnel.sshPort || 22 : 22;
  f.websocket_username.value = websocketRemote ? tunnel.username : "";
  sshCmdInputEl.value = "";

  if (tunnel && tunnel.auth && tunnel.auth.method === "certificate") {
    f.auth_method.value = "certificate";
    f.certificate_id.value = tunnel.auth.certificateId;
    f.password.value = "";
  } else {
    f.auth_method.value = "password";
    f.certificate_id.value = "";
    f.password.value = tunnel && tunnel.auth ? tunnel.auth.password : "";
  }

  updateTunnelTypeFields();
  updateTunnelAuthFields();
  tunnelModalEl.classList.remove("hidden");
  f.name.focus();
}

function openCopyTunnelModal(tunnel) {
  if (!tunnel) return;
  openTunnelModal(tunnel);
  state.editingTunnelId = null;
  tunnelModalTitleEl.textContent = "复制本地隧道";
  const nameInput = tunnelFormEl.elements.name;
  nameInput.value = `${tunnel.name} 副本`;
  nameInput.focus();
  nameInput.select();
}

function closeTunnelModal() {
  tunnelModalEl.classList.add("hidden");
}

async function openCertModal(cert = null) {
  state.editingCertId = cert ? cert.id : null;
  certModalTitleEl.textContent = cert ? "编辑本地证书" : "新建本地证书";
  certModalHintEl.textContent = cert
    ? "仅修改显示名称，不会重新生成密钥。"
    : "Generates a new ed25519 key pair.";
  certSourceFieldsEl.classList.toggle("hidden", Boolean(cert));
  certImportFieldsEl.classList.add("hidden");
  certFormEl.elements.key_source.value = "generate";
  certFormEl.elements.private_key_file.value = "";
  certFormEl.elements.private_key_file.required = false;
  saveCertBtnEl.textContent = cert ? "保存" : "生成";
  let defaultName = cert ? cert.name : "";
  if (!cert) {
    try {
      defaultName = await invoke("local_hostname");
    } catch (_) {
      defaultName = "Local Certificate";
    }
  }
  certFormEl.elements.name.value = defaultName;
  certModalEl.classList.remove("hidden");
  certFormEl.elements.name.focus();
  certFormEl.elements.name.select();
}

function updateCertificateSourceFields() {
  if (state.editingCertId) return;
  const importing = certFormEl.elements.key_source.value === "import";
  certImportFieldsEl.classList.toggle("hidden", !importing);
  certFormEl.elements.private_key_file.required = importing;
  certModalHintEl.textContent = importing
    ? "导入后将从私钥推导公钥，并安全复制到 Keeper 本地目录。"
    : "生成新的 Ed25519 密钥对。";
  saveCertBtnEl.textContent = importing ? "导入" : "生成";
}

function closeCertModal() {
  certModalEl.classList.add("hidden");
  state.editingCertId = null;
}

function updateHostAuthFields() {
  const method = hostFormEl.elements.auth_method.value;
  hostAuthPasswordEl.classList.toggle("hidden", method !== "password");
  hostAuthCertEl.classList.toggle("hidden", method !== "certificate");
}

function updateTunnelAuthFields() {
  const method = tunnelFormEl.elements.auth_method.value;
  tunnelAuthPasswordEl.classList.toggle("hidden", method !== "password");
  tunnelAuthCertEl.classList.toggle("hidden", method !== "certificate");
  tunnelFormEl.elements.certificate_id.required = method === "certificate";
}

function updateTunnelTypeFields() {
  const f = tunnelFormEl.elements;
  const websocket = f.tunnel_type.value === "websocket";
  const websocketRemote = websocket && $("#websocket-listen-mode").value === "remote";
  document.querySelectorAll(".tunnel-ssh-only").forEach((el) => el.classList.toggle("hidden", websocket));
  $("#tunnel-websocket-fields").classList.toggle("hidden", !websocket);
  $("#websocket-ssh-fields").classList.toggle("hidden", !websocketRemote);
  $("#tunnel-auth-password-option").classList.toggle("hidden", websocket);
  $("#tunnel-listen-host-label").textContent = websocketRemote ? "远端监听 IP" : "Local host / IP";
  $("#tunnel-listen-port-label").textContent = websocketRemote ? "远端监听端口" : "Local port";
  f.local_host.placeholder = websocketRemote ? "127.0.0.1 或 0.0.0.0" : "127.0.0.1";
  f.websocket_url.required = websocket;
  f.websocket_url.disabled = !websocket;
  f.websocket_ssh_host.required = websocketRemote;
  f.websocket_ssh_port.required = websocketRemote;
  f.websocket_username.required = websocketRemote;
  ["websocket_ssh_host", "websocket_ssh_port", "websocket_username"].forEach((name) => {
    f[name].disabled = !websocketRemote;
  });
  ["direction", "remote_host", "remote_port", "ssh_host", "ssh_port", "username"].forEach((name) => {
    f[name].disabled = websocket;
  });
  ["remote_host", "remote_port", "ssh_host", "username"].forEach((name) => {
    f[name].required = !websocket;
  });
  if (websocket) {
    f.auth_method.value = "certificate";
  }
  updateTunnelAuthFields();
}

// ---- actions ----------------------------------------------------------------

async function deleteHost(host) {
  if (!(await uiConfirm(`Delete host "${host.name}"?`))) return;
  try {
    if (state.selectedHostId === host.id && state.termId) {
      await disconnectTerminal();
    }
    await invoke("delete_host", { id: host.id });
    delete state.injections[host.id];
    if (state.selectedHostId === host.id) state.selectedHostId = null;
    await loadHosts();
    updateMainView();
  } catch (err) {
    uiAlert(`Error: ${err}`);
  }
}

async function deleteSelectedTunnel() {
  const t = tunnelById(state.selectedTunnelId);
  if (!t) return;
  if (!(await uiConfirm(`Delete tunnel "${t.name}"?`))) return;
  try {
    await invoke("delete_tunnel", { id: t.id });
    state.selectedTunnelId = null;
    await loadTunnels();
    updateMainView();
  } catch (err) {
    uiAlert(`Error: ${err}`);
  }
}

async function deleteSelectedCert() {
  const cert = certById(state.selectedCertId);
  if (!cert) return;
  if (!(await uiConfirm(`Delete certificate "${cert.name}"?`))) return;
  try {
    await invoke("delete_certificate", { id: cert.id });
    state.selectedCertId = null;
    await loadCertificates();
    updateMainView();
  } catch (err) {
    uiAlert(`Error: ${err}`);
  }
}

async function toggleTunnel() {
  const t = tunnelById(state.selectedTunnelId);
  if (!t) return;
  toggleTunnelBtnEl.disabled = true;
  toggleTunnelBtnEl.textContent = t.active ? "Disconnecting…" : "Connecting…";
  try {
    if (t.active) {
      await invoke("tunnel_disconnect", { tunnelId: t.id });
    } else {
      await invoke("tunnel_connect", { tunnelId: t.id });
    }
    await loadTunnels();
    renderTunnelDetail();
  } catch (err) {
    uiAlert(`Error: ${err}`);
    await loadTunnels();
    renderTunnelDetail();
  } finally {
    toggleTunnelBtnEl.disabled = false;
  }
}

async function parseSshCommand() {
  const cmd = sshCmdInputEl.value.trim();
  if (!cmd) return;
  try {
    const t = await invoke("parse_ssh_command", { command: cmd });
    const f = tunnelFormEl.elements;
    f.tunnel_type.value = "ssh";
    updateTunnelTypeFields();
    f.direction.value = t.direction || "local";
    f.local_host.value = t.localHost || "127.0.0.1";
    f.local_port.value = t.localPort;
    f.remote_host.value = t.remoteHost;
    f.remote_port.value = t.remotePort;
    f.ssh_host.value = t.sshHost;
    f.ssh_port.value = t.sshPort;
    f.username.value = t.username;
  } catch (err) {
    uiAlert(`Parse failed: ${err}`);
  }
}

function showTunnelSshCommand() {
  const f = tunnelFormEl.elements;
  const direction = f.direction.value === "remote" ? "remote" : "local";
  const localHost = f.local_host.value.trim() || "127.0.0.1";
  const localPort = f.local_port.value.trim();
  const remoteHost = f.remote_host.value.trim();
  const remotePort = f.remote_port.value.trim();
  const sshHost = f.ssh_host.value.trim();
  const sshPort = f.ssh_port.value.trim() || "22";
  const username = f.username.value.trim();
  const forward = direction === "remote"
    ? `-R ${remoteHost}:${localPort}:${localHost}:${remotePort}`
    : `-L ${localHost}:${localPort}:${remoteHost}:${remotePort}`;
  const destination = username ? `${username}@${sshHost}` : sshHost;
  const portOption = sshPort === "22" ? "" : ` -p ${sshPort}`;
  sshCmdInputEl.value = `ssh -N ${forward}${portOption} ${destination}`;
  sshCmdInputEl.focus();
  sshCmdInputEl.select();
}

// ---- events -----------------------------------------------------------------

$("#nav-hosts").addEventListener("click", () => switchSection("hosts"));
hostSearchInputEl.addEventListener("input", () => {
  state.searchHosts = hostSearchInputEl.value;
  renderHostList();
});
$("#nav-repo").addEventListener("click", () => switchSection("repo"));
$("#nav-proxy").addEventListener("click", () => switchSection("proxy"));
$("#nav-certificates").addEventListener("click", () => switchSection("certificates"));
$("#nav-tunnels").addEventListener("click", () => switchSection("tunnels"));
$("#proxy-indicator").addEventListener("click", () => switchSection("proxy"));
repoCloneUpdateBtnEl.addEventListener("click", onRepoCloneUpdateClick);
repoOpenPathBtnEl.addEventListener("click", openRepoLocalPath);
if (setFormEl) {
  setFormEl.addEventListener("submit", async (e) => {
    e.preventDefault();
    const f = setFormEl.elements;
    const setName = f.name.value.trim();
    const kind = f.kind.value || "manifest";
    if (!setName) {
      uiAlert("请填写软件集名称");
      return;
    }
    if (kind === "git" && !f.git_url.value.trim()) {
      uiAlert("请填写 Git 仓库地址");
      return;
    }
    const payload = {
      setName,
      kind,
      gitUrl: f.git_url.value.trim(),
      gitUsername: f.git_username.value.trim(),
      gitToken: f.git_token.value,
      gitBranch: f.git_branch.value.trim(),
    };
    try {
      const cmd = state.editingSetName ? "update_software_set" : "add_software_set";
      state.softwareSets = (await invoke(cmd, payload)) || [];
      state.selectedSetName = setName;
      state.repoPath = "";
      closeSetModal();
      await loadRepoStatus();
      renderSetList();
      renderRepoStatus();
      if (state.repoStatus && state.repoStatus.cloned) {
        await loadRepoDir();
      } else {
        showRepoUnsynced();
      }
    } catch (err) {
      uiAlert(`Error: ${err}`);
    }
  });
  setFormEl.querySelectorAll('input[name="kind"]').forEach((el) => {
    el.addEventListener("change", updateSetModalKindFields);
  });
}
if ($("#cancel-set-btn")) {
  $("#cancel-set-btn").addEventListener("click", closeSetModal);
}
repoUpBtnEl.addEventListener("click", repoUp);

addBtnEl.addEventListener("click", () => {
  if (state.section === "hosts") openHostModal(null);
  else if (state.section === "tunnels") openTunnelModal(null);
  else if (state.section === "certificates") openCertModal();
  else if (state.section === "repo") onAddSoftwareSet();
});

$("#cancel-host-btn").addEventListener("click", closeHostModal);

$("#edit-tunnel-btn").addEventListener("click", () => {
  hideTunnelMoreMenu();
  const t = tunnelById(state.selectedTunnelId);
  if (t) openTunnelModal(t);
});
let tunnelUploadBusy = false;
async function uploadSelectedTunnel() {
  hideTunnelMoreMenu();
  if (tunnelUploadBusy) return;
  const tunnel = tunnelById(state.selectedTunnelId);
  if (!tunnel) return;
  if (!state.login?.loggedIn) { await uiAlert("请先登录维护中心"); return; }
  if (!(await uiConfirm(`用本地「${tunnel.name}」的配置覆盖服务器上的对应隧道？\n会上传隧道地址、端口和认证配置，不会中断当前连接。`, "上传同步"))) return;
  tunnelUploadBusy = true;
  const button = $("#upload-tunnel-btn");
  button.disabled = true;
  $("#upload-tunnel-label").textContent = "上传中…";
  try {
    await invoke("upload_tunnel", { id: tunnel.id });
    await loadTunnels();
    renderTunnelDetail();
    await uiAlert("隧道配置已上传，并已从服务器读回核对。", "上传成功");
  } catch (error) {
    await uiAlert(`上传同步失败：${error}`, "上传同步");
  } finally {
    tunnelUploadBusy = false;
    button.disabled = false;
    $("#upload-tunnel-label").textContent = "上传同步";
  }
}
$("#upload-tunnel-btn").addEventListener("click", uploadSelectedTunnel);
$("#copy-tunnel-btn").addEventListener("click", () => {
  hideTunnelMoreMenu();
  const t = tunnelById(state.selectedTunnelId);
  if (t) openCopyTunnelModal(t);
});
$("#delete-tunnel-btn").addEventListener("click", () => {
  hideTunnelMoreMenu();
  deleteSelectedTunnel();
});
$("#edit-cert-btn").addEventListener("click", () => {
  hideCertMoreMenu();
  const cert = certById(state.selectedCertId);
  if (cert) openCertModal(cert);
});
if (hostMoreBtnEl) {
  hostMoreBtnEl.addEventListener("click", (e) => {
    toggleMoreMenu(hostMoreMenuEl, hostMoreBtnEl, e);
  });
}
document.querySelectorAll(".more-menu-panel").forEach((panel) => {
  panel.addEventListener("click", (e) => e.stopPropagation());
});
$("#cancel-tunnel-btn").addEventListener("click", closeTunnelModal);
$("#parse-btn").addEventListener("click", parseSshCommand);
$("#check-tunnel-command-btn").addEventListener("click", showTunnelSshCommand);

$("#delete-cert-btn").addEventListener("click", deleteSelectedCert);
$("#cancel-cert-btn").addEventListener("click", closeCertModal);

document.querySelectorAll(".modal-close").forEach((btn) => {
  btn.addEventListener("click", () => {
    const el = document.getElementById(btn.dataset.close);
    if (el) el.classList.add("hidden");
  });
});

// ---- context menu ------------------------------------------------------------

// Disable the browser's default right-click menu on the page (keep it for
// form fields so users can still copy/paste while editing).
document.addEventListener("contextmenu", (e) => {
  const editable = e.target && e.target.closest
    ? e.target.closest("input, textarea, select, [contenteditable]")
    : null;
  if (!editable) e.preventDefault();
});

function setMoreMenuOpen(menuEl, btnEl, open) {
  if (!menuEl) return;
  menuEl.classList.toggle("hidden", !open);
  if (btnEl) btnEl.setAttribute("aria-expanded", open ? "true" : "false");
}

function hideTunnelMoreMenu() {
  setMoreMenuOpen(tunnelMoreMenuEl, tunnelMoreBtnEl, false);
  tunnelMoreBtnEl = null;
}

function hideCertMoreMenu() {
  setMoreMenuOpen(certMoreMenuEl, certMoreBtnEl, false);
  certMoreBtnEl = null;
}

function openTunnelListMenu(tunnelId, button) {
  const wasOpen = tunnelMoreBtnEl === button && !tunnelMoreMenuEl.classList.contains("hidden");
  hideAllMoreMenus();
  if (wasOpen) return;
  selectTunnel(tunnelId);
  tunnelMoreBtnEl = tunnelListEl.querySelector(".item.selected .item-action");
  if (!tunnelMoreBtnEl) return;
  const rect = tunnelMoreBtnEl.getBoundingClientRect();
  tunnelMoreMenuEl.classList.remove("hidden");
  tunnelMoreBtnEl.setAttribute("aria-expanded", "true");
  const menuW = tunnelMoreMenuEl.offsetWidth || 140;
  const menuH = tunnelMoreMenuEl.offsetHeight || 80;
  const left = Math.min(rect.right - menuW, window.innerWidth - menuW - 8);
  const top = Math.min(rect.bottom + 4, window.innerHeight - menuH - 8);
  tunnelMoreMenuEl.style.left = `${Math.max(8, left)}px`;
  tunnelMoreMenuEl.style.top = `${Math.max(8, top)}px`;
}

function openCertListMenu(certId, button) {
  const wasOpen = certMoreBtnEl === button && !certMoreMenuEl.classList.contains("hidden");
  hideAllMoreMenus();
  if (wasOpen) return;
  selectCert(certId);
  certMoreBtnEl = certListEl.querySelector(".item.selected .item-action");
  if (!certMoreBtnEl) return;
  const rect = certMoreBtnEl.getBoundingClientRect();
  certMoreMenuEl.classList.remove("hidden");
  certMoreBtnEl.setAttribute("aria-expanded", "true");
  const menuW = certMoreMenuEl.offsetWidth || 140;
  const menuH = certMoreMenuEl.offsetHeight || 44;
  const left = Math.min(rect.right - menuW, window.innerWidth - menuW - 8);
  const top = Math.min(rect.bottom + 4, window.innerHeight - menuH - 8);
  certMoreMenuEl.style.left = `${Math.max(8, left)}px`;
  certMoreMenuEl.style.top = `${Math.max(8, top)}px`;
}

function hideHostMoreMenu() {
  setMoreMenuOpen(hostMoreMenuEl, hostMoreBtnEl, false);
}

function hideAllMoreMenus() {
  hideTunnelMoreMenu();
  hideCertMoreMenu();
  hideHostMoreMenu();
}

function toggleMoreMenu(menuEl, btnEl, e) {
  e.stopPropagation();
  const willOpen = menuEl.classList.contains("hidden");
  hideContextMenu();
  if (willOpen) setMoreMenuOpen(menuEl, btnEl, true);
}

function hideContextMenu() {
  state.contextHostId = null;
  state.contextSetName = null;
  ctxMenuEl.classList.add("hidden");
  if (setCtxMenuEl) setCtxMenuEl.classList.add("hidden");
  hideAllMoreMenus();
}

function placeContextMenu(el, e) {
  el.classList.remove("hidden");
  const menuW = el.offsetWidth || 160;
  const menuH = el.offsetHeight || 40;
  const pad = 8;
  const x = Math.min(e.clientX, window.innerWidth - menuW - pad);
  const y = Math.min(e.clientY, window.innerHeight - menuH - pad);
  el.style.left = `${Math.max(pad, x)}px`;
  el.style.top = `${Math.max(pad, y)}px`;
}

function openSetContextMenu(e, setName) {
  state.contextSetName = setName;
  if (ctxMenuEl) ctxMenuEl.classList.add("hidden");
  hideAllMoreMenus();
  if (!setCtxMenuEl) return;
  placeContextMenu(setCtxMenuEl, e);
}

function openHostContextMenu(e, hostId) {
  const host = hostById(hostId);
  state.contextHostId = hostId;

  const canManage = !!(host && host.owned);
  ctxEditHostBtnEl.classList.toggle("hidden", !canManage);
  ctxDeleteHostBtnEl.classList.toggle("hidden", !canManage);

  if (setCtxMenuEl) setCtxMenuEl.classList.add("hidden");
  hideAllMoreMenus();
  placeContextMenu(ctxMenuEl, e);
}

ctxEditHostBtnEl.addEventListener("click", () => {
  const host = hostById(state.contextHostId);
  hideContextMenu();
  if (host && host.owned) openHostModal(host);
});

ctxCopyHostBtnEl.addEventListener("click", () => {
  const host = hostById(state.contextHostId);
  hideContextMenu();
  if (host) openCopyHostModal(host);
});

ctxDeleteHostBtnEl.addEventListener("click", () => {
  const host = hostById(state.contextHostId);
  hideContextMenu();
  if (host && host.owned) deleteHost(host);
});

if (ctxEditSetBtnEl) {
  ctxEditSetBtnEl.addEventListener("click", () => {
    const name = state.contextSetName;
    hideContextMenu();
    if (name) onEditSoftwareSet(name);
  });
}
if (ctxDeleteSetBtnEl) {
  ctxDeleteSetBtnEl.addEventListener("click", () => {
    const name = state.contextSetName;
    hideContextMenu();
    if (name) onDeleteSoftwareSet(name);
  });
}

document.addEventListener("click", hideContextMenu);
document.addEventListener("scroll", hideContextMenu, true);
window.addEventListener("resize", hideContextMenu);
window.addEventListener("blur", hideContextMenu);
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") hideContextMenu();
});

async function onCheckEnvClick() {
  const host = hostById(state.selectedHostId);
  if (!host) return;
  const btn = checkEnvBtnEl;
  btn.disabled = true;
  btn.textContent = "检查中…";
  try {
    const result = await invoke("check_host_env", { hostId: host.id });
    const changed = !!(result.sshChanged || result.firewallChanged);
    btn.textContent = changed ? "已修复" : "环境正常";
    btn.title =
      result.message ||
      `AllowTcpForwarding: ${result.allowTcpForwarding} · 端口: ${result.port}`;
  } catch (err) {
    btn.textContent = "检查失败";
    btn.title = String(err);
    uiAlert(`检查环境失败: ${err}`);
  } finally {
    btn.disabled = false;
    setTimeout(() => {
      if (!btn.disabled) {
        btn.textContent = "检查环境";
        btn.title = "检查并修复 sshd TCP Forward、更新服务及组内 K3s 防火墙规则";
      }
    }, 3000);
  }
}

async function onSoftwareSyncClick() {
  const host = hostById(state.selectedHostId);
  if (!host || state.hostSyncing) return;
  let preview;
  try {
    preview = await invoke("preview_host_software_sync");
  } catch (err) {
    uiAlert(`无法检查本地软件集: ${err}`);
    return;
  }
  const ready = (preview && preview.sets) || [];
  const incomplete = (preview && preview.incompleteSets) || [];
  if (!ready.length) {
    const extra = incomplete.length
      ? `\n尚未拉取完成：${incomplete.join("、")}。`
      : "";
    uiAlert(`本地没有已拉取完成的软件，请先在「软件仓库」同步软件集。${extra}`);
    return;
  }
  openSoftwareSyncModal(host, preview);
}

let softwareSyncRoots = [];

function buildSoftwareSyncTree(entries) {
  const nodes = new Map();
  for (const entry of entries || []) {
    const path = String(entry.path || "");
    if (!path) continue;
    nodes.set(path, {
      path,
      name: path.split("/").pop(),
      isDir: !!entry.isDir,
      files: Number(entry.files || 0),
      bytes: Number(entry.bytes || 0),
      parent: null,
      children: [],
      checkbox: null,
    });
  }
  const roots = [];
  for (const node of nodes.values()) {
    const slash = node.path.lastIndexOf("/");
    const parent = slash >= 0 ? nodes.get(node.path.slice(0, slash)) : null;
    if (parent) {
      node.parent = parent;
      parent.children.push(node);
    } else {
      roots.push(node);
    }
  }
  const sortNodes = (items) => {
    items.sort((left, right) => {
      if (left.isDir !== right.isDir) return left.isDir ? -1 : 1;
      return left.name.localeCompare(right.name, "zh-CN");
    });
    items.forEach((item) => sortNodes(item.children));
  };
  sortNodes(roots);
  return roots;
}

function softwareSyncNodeMeta(node) {
  return node.isDir
    ? `${node.files} 个文件 · ${formatBytes(node.bytes)}`
    : formatBytes(node.bytes);
}

function renderSoftwareSyncNode(node) {
  const checkbox = document.createElement("input");
  checkbox.type = "checkbox";
  checkbox.setAttribute("aria-label", `选择 ${node.path}`);
  node.checkbox = checkbox;

  const row = document.createElement(node.isDir ? "div" : "label");
  row.className = "software-sync-tree-row";
  const icon = document.createElement("span");
  icon.className = "software-sync-tree-icon";
  icon.textContent = node.isDir ? "📁" : "📄";
  const name = document.createElement("span");
  name.className = "software-sync-tree-name";
  name.textContent = node.name;
  name.title = node.path;
  const meta = document.createElement("span");
  meta.className = "software-sync-tree-meta";
  meta.textContent = softwareSyncNodeMeta(node);
  row.append(checkbox, icon, name, meta);

  checkbox.addEventListener("click", (event) => event.stopPropagation());
  checkbox.addEventListener("change", () => {
    setSoftwareSyncNodeChecked(node, checkbox.checked);
    updateSoftwareSyncAncestors(node.parent);
    updateSoftwareSyncSelectionSummary();
  });

  if (!node.isDir) return row;
  const details = document.createElement("details");
  details.open = false;
  const summary = document.createElement("summary");
  summary.className = "software-sync-tree-summary";
  const expander = document.createElement("span");
  expander.className = "software-sync-tree-expander";
  expander.textContent = "▶";
  expander.setAttribute("aria-hidden", "true");
  summary.append(expander, row);
  const children = document.createElement("div");
  children.className = "software-sync-tree-children";
  node.children.forEach((child) => children.append(renderSoftwareSyncNode(child)));
  details.addEventListener("toggle", () => {
    expander.textContent = details.open ? "▼" : "▶";
  });
  details.append(summary, children);
  return details;
}

function setSoftwareSyncNodeChecked(node, checked) {
  if (node.checkbox) {
    node.checkbox.checked = checked;
    node.checkbox.indeterminate = false;
  }
  node.children.forEach((child) => setSoftwareSyncNodeChecked(child, checked));
}

function updateSoftwareSyncAncestors(node) {
  if (!node || !node.checkbox) return;
  const children = node.children.filter((child) => child.checkbox);
  const allChecked = children.length > 0 && children.every((child) => child.checkbox.checked);
  const someChecked = children.some(
    (child) => child.checkbox.checked || child.checkbox.indeterminate,
  );
  node.checkbox.checked = allChecked;
  node.checkbox.indeterminate = !allChecked && someChecked;
  updateSoftwareSyncAncestors(node.parent);
}

function forEachSoftwareSyncNode(nodes, callback) {
  nodes.forEach((node) => {
    callback(node);
    forEachSoftwareSyncNode(node.children, callback);
  });
}

function selectedSoftwareSyncPaths() {
  const selected = [];
  const visit = (node) => {
    if (node.isDir && node.checkbox.checked && !node.checkbox.indeterminate) {
      selected.push(node.path);
      return;
    }
    if (!node.isDir && node.checkbox.checked) {
      selected.push(node.path);
      return;
    }
    node.children.forEach(visit);
  };
  softwareSyncRoots.forEach(visit);
  return selected;
}

function updateSoftwareSyncSelectionSummary() {
  let files = 0;
  let bytes = 0;
  forEachSoftwareSyncNode(softwareSyncRoots, (node) => {
    if (!node.isDir && node.checkbox && node.checkbox.checked) {
      files += 1;
      bytes += node.bytes;
    }
  });
  softwareSyncSelectionSummaryEl.textContent = files
    ? `已选择 ${files} 个文件 · ${formatBytes(bytes)}`
    : "尚未选择";
  confirmSoftwareSyncBtnEl.disabled = files === 0 || state.hostSyncing;
}

function setAllSoftwareSyncNodes(checked) {
  softwareSyncRoots.forEach((node) => setSoftwareSyncNodeChecked(node, checked));
  updateSoftwareSyncSelectionSummary();
}

function closeSoftwareSyncModal() {
  softwareSyncModalEl.classList.add("hidden");
  softwareSyncModalEl.dataset.hostId = "";
}

function openSoftwareSyncModal(host, preview) {
  softwareSyncRoots = buildSoftwareSyncTree(preview.entries || []);
  softwareSyncTreeEl.replaceChildren();
  softwareSyncRoots.forEach((node) => softwareSyncTreeEl.append(renderSoftwareSyncNode(node)));
  softwareSyncModalEl.dataset.hostId = host.id;
  softwareSyncModalHintEl.textContent = `选择要同步到主机「${host.name}」上 cangling-update 软件仓库的目录或文件。选择目录会包含其中全部文件。`;
  const incomplete = (preview && preview.incompleteSets) || [];
  softwareSyncIncompleteEl.textContent = incomplete.length
    ? `尚未拉取完成、本次不可选择：${incomplete.join("、")}。`
    : "";
  softwareSyncIncompleteEl.classList.toggle("hidden", !incomplete.length);
  softwareSyncModalEl.classList.remove("hidden");
  updateSoftwareSyncSelectionSummary();
}

async function syncSelectedHostSoftware() {
  const hostId = softwareSyncModalEl.dataset.hostId;
  const host = hostById(hostId);
  const paths = selectedSoftwareSyncPaths();
  if (!host || state.hostSyncing || !paths.length) return;
  closeSoftwareSyncModal();
  state.hostSyncing = true;
  renderSoftwareSyncBtn();
  renderHostSyncProgress({
    current: 0,
    total: 0,
    file: "",
    action: "upload",
    bytesDone: 0,
    bytesTotal: 0,
    overallDone: 0,
    overallTotal: 0,
    remotePath: "",
  });
  try {
    const result = await invoke("sync_host_software", { hostId: host.id, paths });
    hideHostSyncProgress();
    const extra =
      result && result.totalFiles
        ? `上传 ${result.uploaded} · 跳过 ${result.skipped}` +
          (result.failed ? ` · 失败 ${result.failed}` : "")
        : "";
    const sets =
      result && result.sets && result.sets.length
        ? `\n已上传软件集：${result.sets.join("、")}`
        : "";
    const incomplete =
      result && result.incompleteSets && result.incompleteSets.length
        ? `\n未上传（本地未拉取完成）：${result.incompleteSets.join("、")}`
        : "";
    const path = result && result.remotePath ? `\n远端：${result.remotePath}` : "";
    if (result && result.error) {
      uiAlert(`部分文件同步失败: ${result.error}${sets}${incomplete}${path}`);
    } else {
      uiAlert(`软件已同步到 Master 软件仓库。${extra}${sets}${incomplete}${path}`, "软件同步");
    }
  } catch (err) {
    hideHostSyncProgress();
    uiAlert(`软件同步失败: ${err}`);
  } finally {
    state.hostSyncing = false;
    renderSoftwareSyncBtn();
  }
}

async function probeClusterConsole(host) {
  const info = await invoke("cluster_console_url", { hostId: host.id });
  rememberClusterPort(host.id, info && info.port);
  return info && info.url ? String(info.url) : "";
}

async function onResourceMgrClick() {
  const host = hostById(state.selectedHostId);
  if (!host || state.clusterConnecting) return;
  const open =
    clusterFrameEl &&
    !clusterFrameEl.classList.contains("hidden") &&
    state.clusterFrameHostId === host.id;
  if (open) {
    hideClusterFrame();
    return;
  }
  const gen = ++state.clusterConnectGen;
  state.clusterConnecting = true;
  renderClusterMgrBtn();
  try {
    const url = await probeClusterConsole(host);
    if (gen !== state.clusterConnectGen || state.selectedHostId !== host.id) return;
    state.clusterConnecting = false;
    if (!url) {
      renderClusterMgrBtn();
      uiAlert("打开集群控制台失败: 未得到控制台地址");
      return;
    }
    state.clusterFrameHostId = host.id;
    showClusterFrame(url);
  } catch (err) {
    if (gen === state.clusterConnectGen) {
      state.clusterConnecting = false;
      renderClusterMgrBtn();
      uiAlert(`打开集群控制台失败: ${err}`);
    }
  }
}

async function onClusterFrameExternal() {
  const url = state.clusterFrameUrl || clusterMgrUrl(hostById(state.selectedHostId));
  if (!url) return;
  try {
    await invoke("open_url", { url });
  } catch (err) {
    uiAlert(`打开集群管理失败: ${err}`);
  }
}

toggleTunnelBtnEl.addEventListener("click", toggleTunnel);
if (hostListToggleEl) hostListToggleEl.addEventListener("click", toggleHostList);
termToggleBtnEl.addEventListener("click", toggleTerminal);
checkEnvBtnEl.addEventListener("click", onCheckEnvClick);
resourceMgrBtnEl.addEventListener("click", onResourceMgrClick);
if (clusterFrameCloseEl) clusterFrameCloseEl.addEventListener("click", hideClusterFrame);
if (clusterFrameRefreshEl) {
  clusterFrameRefreshEl.addEventListener("click", async () => {
    const host = hostById(state.selectedHostId);
    if (!host || state.clusterConnecting) return;
    const gen = ++state.clusterConnectGen;
    state.clusterConnecting = true;
    renderClusterMgrBtn();
    try {
      const url = await probeClusterConsole(host);
      if (gen !== state.clusterConnectGen || state.selectedHostId !== host.id) return;
      state.clusterConnecting = false;
      if (!url) {
        renderClusterMgrBtn();
        return;
      }
      state.clusterFrameHostId = host.id;
      showClusterFrame(url, { reload: true });
    } catch (err) {
      if (gen === state.clusterConnectGen) {
        state.clusterConnecting = false;
        renderClusterMgrBtn();
        uiAlert(`刷新集群控制台失败: ${err}`);
      }
    }
  });
}
if (clusterFrameExternalEl) {
  clusterFrameExternalEl.addEventListener("click", onClusterFrameExternal);
}
if (softwareSyncBtnEl) {
  softwareSyncBtnEl.addEventListener("click", onSoftwareSyncClick);
}
if (softwareSyncSelectAllEl) {
  softwareSyncSelectAllEl.addEventListener("click", () => setAllSoftwareSyncNodes(true));
}
if (softwareSyncClearEl) {
  softwareSyncClearEl.addEventListener("click", () => setAllSoftwareSyncNodes(false));
}
if (cancelSoftwareSyncBtnEl) {
  cancelSoftwareSyncBtnEl.addEventListener("click", closeSoftwareSyncModal);
}
if (confirmSoftwareSyncBtnEl) {
  confirmSoftwareSyncBtnEl.addEventListener("click", syncSelectedHostSoftware);
}
injectBtnEl.addEventListener("click", toggleInject);
updateBtnEl.addEventListener("click", () => {
  onCanglingUpdateClick().catch((err) => {
    console.error("安装/更新 cangling-update 失败", err);
    uiAlert(`安装/更新程序失败：${err}`);
    updateHostActionsUI();
  });
});
roleSwitchEl.addEventListener("click", (e) => {
  const btn = e.target.closest("[data-role]");
  if (!btn || btn.disabled) return;
  onRoleSwitchClick(btn.dataset.role);
});
clusterTokenCopyEl.addEventListener("click", copyClusterToken);
installRootCertBtnEl.addEventListener("click", installRootCertificate);
appUpdateBtnEl.addEventListener("click", onAppUpdateClick);

hostFormEl.querySelectorAll('input[name="auth_method"]').forEach((r) => {
  r.addEventListener("change", updateHostAuthFields);
});
tunnelFormEl.querySelectorAll('input[name="auth_method"]').forEach((r) => {
  r.addEventListener("change", updateTunnelAuthFields);
});
tunnelFormEl.elements.tunnel_type.addEventListener("change", updateTunnelTypeFields);
$("#websocket-listen-mode").addEventListener("change", updateTunnelTypeFields);

hostFormEl.addEventListener("submit", async (e) => {
  e.preventDefault();
  const f = hostFormEl.elements;
  const method = f.auth_method.value;
  const host = {
    name: f.name.value.trim(),
    hostname: f.hostname.value.trim(),
    port: parseInt(f.port.value, 10) || 22,
    update_port: parseInt(f.update_port.value, 10) || 5400,
    username: f.username.value.trim(),
    inject_remote_port: parseInt(f.inject_remote_port.value, 10) || 7890,
    catalog: f.catalog.value.trim(),
    is_public: f.is_public.checked,
    auth:
      method === "certificate"
        ? { method: "certificate", certificateId: f.certificate_id.value }
        : { method: "password", password: f.password.value },
  };
  try {
    const editingId = state.editingHostId;
    if (editingId) {
      host.id = editingId;
      await invoke("update_host", { host });
    } else {
      const added = await invoke("add_host", { host });
      state.selectedHostId = added.id;
    }
    closeHostModal();
    await loadHosts();
    selectHost(editingId || state.selectedHostId);
  } catch (err) {
    uiAlert(`Error: ${err}`);
  }
});

tunnelFormEl.addEventListener("submit", async (e) => {
  e.preventDefault();
  const f = tunnelFormEl.elements;
  const method = f.auth_method.value;
  const websocket = f.tunnel_type.value === "websocket";
  const websocketRemote = websocket && $("#websocket-listen-mode").value === "remote";
  const tunnel = {
    name: f.name.value.trim(),
    tunnelType: websocket ? "websocket" : "ssh",
    websocketUrl: f.websocket_url.value.trim(),
    direction: websocket ? (websocketRemote ? "remote" : "local") : f.direction.value || "local",
    localHost: websocketRemote ? "127.0.0.1" : f.local_host.value.trim() || "127.0.0.1",
    localPort: parseInt(f.local_port.value, 10) || 0,
    remoteHost: websocketRemote ? f.local_host.value.trim() : f.remote_host.value.trim(),
    remotePort: parseInt(f.remote_port.value, 10) || 0,
    sshHost: websocketRemote ? f.websocket_ssh_host.value.trim() : f.ssh_host.value.trim(),
    sshPort: websocketRemote ? parseInt(f.websocket_ssh_port.value, 10) || 22 : parseInt(f.ssh_port.value, 10) || 22,
    username: websocketRemote ? f.websocket_username.value.trim() : f.username.value.trim(),
    auth:
      method === "certificate"
        ? { method: "certificate", certificateId: f.certificate_id.value }
        : { method: "password", password: f.password.value },
  };
  try {
    const editingId = state.editingTunnelId;
    if (editingId) {
      tunnel.id = editingId;
      await invoke("update_tunnel", { tunnel });
    } else {
      const added = await invoke("add_tunnel", { tunnel });
      state.selectedTunnelId = added.id;
    }
    closeTunnelModal();
    await loadTunnels();
    selectTunnel(editingId || state.selectedTunnelId);
  } catch (err) {
    uiAlert(`Error: ${err}`);
  }
});

certFormEl.addEventListener("submit", async (e) => {
  e.preventDefault();
  const name = certFormEl.elements.name.value.trim();
  if (!name) return;
  try {
    const editingId = state.editingCertId;
    let cert;
    if (editingId) {
      cert = await invoke("update_certificate_name", { id: editingId, name });
    } else if (certFormEl.elements.key_source.value === "import") {
      const file = certFormEl.elements.private_key_file.files[0];
      if (!file) {
        uiAlert("请选择私钥文件");
        return;
      }
      const privateKey = await file.text();
      cert = await invoke("import_private_key", { name, privateKey });
    } else {
      cert = await invoke("add_certificate", { name });
    }
    closeCertModal();
    await loadCertificates();
    selectCert(cert.id);
    if (state.login?.loggedIn) await syncCertificates();
  } catch (err) {
    uiAlert(`Error: ${err}`);
  }
});

certFormEl.querySelectorAll('input[name="key_source"]').forEach((el) => {
  el.addEventListener("change", updateCertificateSourceFields);
});

listen("tunnel-diagnostic", (event) => {
  const { id, diagnostic } = event.payload || {};
  const tunnel = state.tunnels.find(t => t.id === id);
  if (!tunnel) return;
  tunnel.diagnostic = diagnostic;
  renderTunnelList();
  if (state.selectedTunnelId === id) renderTunnelDetail();
});

$("#tunnel-logs-btn").onclick = async () => {
  try {
    const log = await invoke("read_logs");
    const modal = document.createElement("div");
    modal.className = "dialog keeper-log-dialog";
    const box = document.createElement("div");
    box.className = "dialog-box";
    box.setAttribute("role", "dialog"); box.setAttribute("aria-modal", "true"); box.setAttribute("aria-label", "运行日志");
    const title = document.createElement("h2"); title.textContent = "运行日志";
    const path = document.createElement("p"); path.className = "mono"; path.textContent = log.path;
    const output = document.createElement("pre"); output.textContent = log.content || "暂无日志";
    const close = document.createElement("button"); close.className = "btn"; close.textContent = "关闭";
    const previousFocus = document.activeElement;
    const dismiss = () => { modal.remove(); previousFocus?.focus(); };
    close.onclick = dismiss;
    modal.onkeydown = e => {
      if (e.key === "Escape") { e.stopPropagation(); dismiss(); }
      if (e.key === "Tab") { e.preventDefault(); close.focus(); }
    };
    box.append(title, path, output, close); modal.append(box); document.body.append(modal);
    close.focus(); output.scrollTop = output.scrollHeight;
  } catch (error) { uiAlert(`读取日志失败：${error}`); }
};

listen("tunnel-stopped", async () => {
  await loadTunnels();
  renderTunnelDetail();
});

listen("service-shutdown", showServiceClosedPage);

listen("app-update-progress", (e) => {
  if (!state.appUpdateBusy) return;
  applyAppUpdateProgress(e.payload || {});
});

listen("cangling-update-progress", (e) => {
  const p = e.payload || {};
  if (p.hostId && state.selectedHostId && p.hostId !== state.selectedHostId) return;
  if (!state.updateBusy && p.phase !== "error" && p.phase !== "done") return;
  const pct = Number(p.pct);
  const msg = String(p.message || "").trim();
  if (p.phase === "error") {
    setUpdateButton({
      disabled: false,
      text: shortUpdateError(msg || "更新失败"),
      title: msg || "更新失败",
      cls: "error",
    });
    return;
  }
  const baseLabel = msg || "更新中…";
  const hasProgress = Number.isFinite(pct) && pct >= 0 && pct <= 100;
  const label = hasProgress ? `${baseLabel} ${Math.round(pct)}%` : baseLabel;
  setUpdateButton({
    disabled: true,
    text: label,
    title: baseLabel,
    cls: p.phase === "done" ? "up-to-date" : "primary",
  });
});

listen("host-software-sync-progress", (e) => {
  const p = e.payload || {};
  if (p.hostId && state.selectedHostId && p.hostId !== state.selectedHostId) return;
  // WebSocket events can arrive after the command promise has resolved. Ignore
  // those stale progress events so they cannot reopen a completed sync panel.
  if (!state.hostSyncing) return;
  renderHostSyncProgress(p);
  renderSoftwareSyncBtn();
});

listen("repo-sync-progress", (e) => {
  const p = e.payload || {};
  if (p.setName && state.selectedSetName && p.setName !== state.selectedSetName) return;
  // Ignore queued events delivered after the command promise has completed;
  // otherwise an old event can reopen a progress panel that was already closed.
  if (!state.repoSyncing) return;
  renderRepoProgress(p);
  const git =
    p.action === "git" || p.action === "git-clone" || p.action === "git-fetch" || p.action === "git-lfs";
  const action = repoProgressActionLabel(p.action);
  const bytes =
    (p.action === "download" || git) && (p.bytesDone || p.bytesTotal)
      ? p.bytesTotal
        ? ` · ${formatBytes(p.bytesDone || 0)} / ${formatBytes(p.bytesTotal)}`
        : ` · ${formatBytes(p.bytesDone || 0)}`
      : "";
  repoStatusLineEl.textContent = git
    ? `Git ${action}中 ${p.current || 0}% · ${p.file || ""}${bytes}`
    : `同步中 ${p.current || 0}/${p.total || 0} · ${action} ${p.file || ""}${bytes}`;
});

listen("proxy-status", (e) => {
  applyProxyStatus(e.payload);
});

listen("proxy-injection", (e) => {
  const info = e.payload;
  if (!info || !info.hostId) return;
  state.injections[info.hostId] = info;
  if (info.hostId === state.selectedHostId) {
    updateInjectUI();
    if (state.termId) probeCanglingUpdate();
  }
});

function selectedProxyMode() {
  const el = document.querySelector('input[name="proxy_mode"]:checked');
  return el ? el.value : "local";
}

document.querySelectorAll('input[name="proxy_mode"]').forEach((r) => {
  r.addEventListener("change", () => {
    const mode = selectedProxyMode();
    $("#proxy-option-local").classList.toggle("selected", mode === "local");
    $("#proxy-option-existing").classList.toggle("selected", mode === "existing");
  });
});

$("#proxy-option-local").addEventListener("click", (e) => {
  if (e.target.closest("button, input[type='number'], input[type='text']")) return;
  document.querySelector('input[name="proxy_mode"][value="local"]').checked = true;
  document.querySelector('input[name="proxy_mode"][value="local"]').dispatchEvent(new Event("change"));
});
$("#proxy-option-existing").addEventListener("click", (e) => {
  if (e.target.closest("button, input[type='number'], input[type='text']")) return;
  document.querySelector('input[name="proxy_mode"][value="existing"]').checked = true;
  document.querySelector('input[name="proxy_mode"][value="existing"]').dispatchEvent(new Event("change"));
});

async function startLocalProxy() {
  const port = parseInt($("#proxy-local-port").value, 10) || 0;
  const btn = $("#proxy-start-btn");
  btn.disabled = true;
  btn.textContent = "启动中…";
  try {
    const status = await invoke("start_local_proxy", { port });
    applyProxyStatus(status);
    if (!proxyIsUsable(status)) {
      uiAlert(status.message || "Proxy started but probe failed");
    }
  } catch (err) {
    uiAlert(`Error: ${err}`);
  } finally {
    btn.disabled = false;
    btn.textContent = "启动";
  }
}

async function useExistingProxy() {
  const host = $("#proxy-exist-host").value.trim();
  const port = parseInt($("#proxy-exist-port").value, 10) || 0;
  const btn = $("#proxy-use-btn");
  btn.disabled = true;
  btn.textContent = "检测中…";
  try {
    const status = await invoke("use_existing_proxy", { host, port });
    applyProxyStatus(status);
    if (!proxyIsUsable(status)) {
      uiAlert(status.message || "Existing proxy is not usable");
    }
  } catch (err) {
    uiAlert(`Error: ${err}`);
  } finally {
    btn.disabled = false;
    btn.textContent = "使用";
  }
}

async function checkProxy() {
  const btn = $("#proxy-check-btn");
  btn.disabled = true;
  try {
    const status = await invoke("check_proxy");
    applyProxyStatus(status);
  } catch (err) {
    uiAlert(`Error: ${err}`);
  } finally {
    btn.disabled = false;
  }
}

async function stopProxy() {
  try {
    const status = await invoke("stop_proxy");
    applyProxyStatus(status);
  } catch (err) {
    uiAlert(`Error: ${err}`);
  }
}

$("#proxy-start-btn").addEventListener("click", startLocalProxy);
$("#proxy-use-btn").addEventListener("click", useExistingProxy);
$("#proxy-check-btn").addEventListener("click", checkProxy);
$("#proxy-stop-btn").addEventListener("click", stopProxy);

listen("terminal-data", (e) => {
  if (e.payload.id === state.termId && term) {
    term.write(e.payload.data);
  }
});

listen("terminal-closed", (e) => {
  if (e.payload === state.termId) {
    state.termId = null;
    state.connectedHostId = null;
    updateTerminalUI();
    if (term) term.write("\r\n\x1b[90m[disconnected]\x1b[0m\r\n");
  }
});

// Double-click an empty input to fill it with its placeholder text.
document.addEventListener("dblclick", (event) => {
  const el = event.target;
  if (
    el instanceof HTMLInputElement &&
    el.type !== "password" &&
    el.placeholder &&
    el.value.trim() === ""
  ) {
    el.value = el.placeholder;
  }
});

// ---- custom dialog (alert / confirm / prompt) --------------------------------

const uiDialogEl = $("#ui-dialog");
const uiDialogTitleEl = $("#ui-dialog-title");
const uiDialogMessageEl = $("#ui-dialog-message");
const uiDialogInputEl = $("#ui-dialog-input");
const uiDialogCancelBtnEl = $("#ui-dialog-cancel");
const uiDialogOkBtnEl = $("#ui-dialog-ok");
const uiDialogCloseBtnEl = $("#ui-dialog-close");

let uiDialogResolver = null;
let uiDialogTimer;
let uiDialogMode = "alert"; // "alert" | "confirm" | "prompt"

function setDialogMessage(text) {
  const s = String(text ?? "");
  uiDialogMessageEl.textContent = "";
  const urlRe = /(https?:\/\/[^\s]+)/g;
  let last = 0;
  let m;
  while ((m = urlRe.exec(s))) {
    if (m.index > last) {
      uiDialogMessageEl.appendChild(document.createTextNode(s.slice(last, m.index)));
    }
    const url = m[1];
    const a = document.createElement("a");
    a.href = url;
    a.textContent = url;
    a.target = "_blank";
    a.rel = "noopener";
    a.addEventListener("click", (e) => {
      e.preventDefault();
      invoke("open_url", { url }).catch(() => {
        window.open(url, "_blank", "noopener");
      });
    });
    uiDialogMessageEl.appendChild(a);
    last = m.index + url.length;
  }
  if (last < s.length) {
    uiDialogMessageEl.appendChild(document.createTextNode(s.slice(last)));
  }
}

function uiDialogOpen({ title, message, mode, defaultValue }) {
  clearTimeout(uiDialogTimer);
  if (mode === "alert") uiDialogTimer = setTimeout(() => uiDialogClose(undefined), 5000);
  uiDialogMode = mode;
  uiDialogTitleEl.textContent = title;
  setDialogMessage(message);
  uiDialogInputEl.classList.toggle("hidden", mode !== "prompt");
  uiDialogCancelBtnEl.classList.toggle("hidden", mode === "alert");
  uiDialogCloseBtnEl.classList.toggle("hidden", mode === "alert");
  uiDialogInputEl.value = defaultValue == null ? "" : String(defaultValue);
  uiDialogEl.classList.remove("hidden");
  if (mode === "prompt") {
    uiDialogInputEl.focus();
    uiDialogInputEl.select();
  } else {
    uiDialogOkBtnEl.focus();
  }
}

function uiDialogClose(value) {
  clearTimeout(uiDialogTimer);
  uiDialogEl.classList.add("hidden");
  const resolve = uiDialogResolver;
  uiDialogResolver = null;
  if (resolve) resolve(value);
}

function uiDialogOk() {
  if (uiDialogMode === "confirm") uiDialogClose(true);
  else if (uiDialogMode === "prompt") uiDialogClose(uiDialogInputEl.value);
  else uiDialogClose(undefined);
}

function uiDialogCancel() {
  if (uiDialogMode === "prompt") uiDialogClose(null);
  else if (uiDialogMode === "confirm") uiDialogClose(false);
  else uiDialogClose(undefined);
}

function showDialog(options) {
  // Defensively settle a dialog that is somehow already open.
  if (uiDialogResolver) {
    const prev = uiDialogResolver;
    uiDialogResolver = null;
    prev(null);
  }
  return new Promise((resolve) => {
    uiDialogResolver = resolve;
    uiDialogOpen(options);
  });
}

async function uiAlert(message, title = "提示") {
  await showDialog({ title, message: String(message ?? ""), mode: "alert" });
}

async function uiConfirm(message, title = "确认") {
  return await showDialog({ title, message: String(message ?? ""), mode: "confirm" });
}

async function uiPrompt(message, defaultValue = "", title = "输入") {
  return await showDialog({
    title,
    message: String(message ?? ""),
    mode: "prompt",
    defaultValue,
  });
}

async function closeKeeperService() {
  if (!(await uiConfirm("关闭后所有终端、隧道和同步任务都会停止。确定关闭服务吗？", "关闭服务"))) {
    return;
  }
  serviceCloseBtnEl.disabled = true;
  try {
    await invoke("shutdown_app");
    showServiceClosedPage();
  } catch (error) {
    serviceCloseBtnEl.disabled = false;
    await uiAlert(`关闭服务失败：${error}`);
  }
}

function showServiceClosedPage() {
  window.__KEEPER__.shutdownTransport?.();
  document.title = "服务已关闭";
  document.body.innerHTML = `
    <main class="service-closed-page">
      <section class="service-closed-card" role="status">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M18 6 6 18M6 6l12 12"/>
          <circle cx="12" cy="12" r="10"/>
        </svg>
        <h1>服务已关闭</h1>
        <p>可以关闭此页面。再次点击桌面上的 Cangling Keeper 快捷方式即可重新启动。</p>
      </section>
    </main>`;
}

uiDialogOkBtnEl.addEventListener("click", uiDialogOk);
uiDialogCancelBtnEl.addEventListener("click", uiDialogCancel);
uiDialogCloseBtnEl.addEventListener("click", uiDialogCancel);
uiDialogInputEl.addEventListener("keydown", (e) => {
  if (e.key === "Enter") {
    e.preventDefault();
    uiDialogOk();
  }
});
uiDialogEl.addEventListener("mousedown", (e) => {
  if (e.target === uiDialogEl) uiDialogCancel();
});
serviceCloseBtnEl.addEventListener("click", closeKeeperService);
document.addEventListener("keydown", (e) => {
  if (uiDialogEl.classList.contains("hidden")) return;
  if (e.key === "Escape") {
    e.preventDefault();
    uiDialogCancel();
  }
});

// ---- init -------------------------------------------------------------------

(async () => {
  await ensureTerminalFont();
  initTerminal();
  updateTerminalUI();
  loadRootCertificateStatus();
  checkAppUpdate();
  const loginStatusLoaded = await loadLoginStatus();
  promptInitialLogin(loginStatusLoaded);
  try {
    await Promise.all([
      loadHosts(),
      loadTunnels(),
      loadCertificates(),
      loadProxy(),
      loadInjections(),
    ]);
    const p = state.proxy;
    if (p && p.mode === "local" && p.enabled && p.port && !p.running) {
      try {
        applyProxyStatus(await invoke("start_local_proxy", { port: p.port }));
      } catch (_) {
        await loadProxy();
      }
    } else if (p && p.mode === "existing" && p.port) {
      try {
        applyProxyStatus(await invoke("check_proxy"));
      } catch (_) {}
    }
  } catch (err) {
    uiAlert(`Failed to load data: ${err}`);
  }

  // If the user is already logged in, run a full background sync so shared
  // hosts, deletions, and locally-created hosts waiting to upload are handled.
  autoSyncIfLoggedIn();
  applySidebarVisibility();
})();

$("#rename-cert-btn").addEventListener("click", () => {
  const cert = certById(state.selectedCertId);
  if (cert) openCertModal(cert);
});

async function syncCertificates() {
  const button = $("#sync-cert-btn");
  const status = $("#cert-sync-status");
  button.disabled = true; status.textContent = "正在同步证书…";
  try {
    const result = await invoke("sync_certificates");
    await loadCertificates();
    if (state.selectedCertId) selectCert(state.selectedCertId);
    status.textContent = `证书同步完成：上传 ${result.uploaded}，下载 ${result.downloaded}，更新名称 ${result.renamed}。`;
  } catch (error) {
    status.textContent = `证书同步失败：${error}。本地证书已保留。`;
  } finally { button.disabled = false; }
}
$("#sync-cert-btn").addEventListener("click", syncCertificates);

// Read the running version independently, so failed network checks retain it.
fetch('/api/health').then(response=>response.json()).then(health=>{
  if(health.version){const version='v'+health.version.replace(/^v/,'');for(const id of ['account-current-version','agent-brand-version']){const node=document.getElementById(id);if(node)node.textContent=version;}}
}).catch(()=>{for(const id of ['account-current-version','agent-brand-version']){const node=document.getElementById(id);if(node)node.textContent='无法读取版本';}});

async function refreshLoginCaptcha(){
  clearTimeout(loginCaptchaTimer);
  const sequence=++loginCaptchaSequence,serverUrl=loginFormEl.elements.server_url.value.trim();
  const image=document.getElementById('login-captcha-image'),placeholder=document.getElementById('login-captcha-placeholder'),button=document.getElementById('login-captcha-refresh'),status=document.getElementById('login-captcha-status');
  loginFormEl.elements.code.value='';loginFormEl.elements.captcha_uuid.value='';image.hidden=true;image.removeAttribute('src');placeholder.hidden=false;placeholder.textContent='加载中…';status.textContent='';button.setAttribute('aria-busy','true');
  try{
    if(!serverUrl)throw new Error('请先填写服务器地址');
    const data=await invoke('login_captcha',{serverUrl});
    if(sequence!==loginCaptchaSequence || serverUrl!==loginFormEl.elements.server_url.value.trim() || loginModalEl.classList.contains('hidden'))return;
    if(data.captchaEnabled===false || data.enabled===false){placeholder.textContent='无需验证码';return;}
    if(!data.image || !data.uuid)throw new Error('服务器未返回有效验证码');
    loginFormEl.elements.captcha_uuid.value=data.uuid;image.src='data:image/jpeg;base64,'+data.image;image.hidden=false;placeholder.hidden=true;
  }catch(error){if(sequence===loginCaptchaSequence){placeholder.textContent='点击重试';status.textContent='验证码获取失败：'+String(error);}}
  finally{if(sequence===loginCaptchaSequence)button.removeAttribute('aria-busy');}
}
document.getElementById('login-captcha-refresh').addEventListener('click',refreshLoginCaptcha);
loginFormEl.elements.server_url.addEventListener('input',()=>{
  ++loginCaptchaSequence;clearTimeout(loginCaptchaTimer);loginFormEl.elements.code.value='';loginFormEl.elements.captcha_uuid.value='';document.getElementById('login-captcha-image').hidden=true;document.getElementById('login-captcha-placeholder').hidden=false;document.getElementById('login-captcha-placeholder').textContent='加载中…';
  loginCaptchaTimer=setTimeout(refreshLoginCaptcha,400);
});

document.getElementById('agent-brand-update')?.addEventListener('click',()=>window.dispatchEvent(new CustomEvent('keeper-open-update')));
