mod agent_project_roots;
mod agent_capabilities;
mod agent_test_summary;
mod agent_evidence;
mod agent_task_focus;
mod agent_project_resources;
mod agent_earth;
mod agent_segmentation;
mod agent_earth_receipts;
mod agent_earth_catalog;
mod agent_earth_tiles;
mod agent_earth_models;
mod cis_models;
mod cis_agents;
mod cis_mcps;
mod cis_mcp_exports;
mod agent;
mod agent_speech;
mod agent_profiles;
mod agent_account;
mod agent_attachments;
mod agent_backup;
mod agent_history;
mod agent_project_trash;
mod agent_skill_library;
mod agent_skills;
mod agent_mcp;
mod agent_map_mcp;
mod agent_search_mcp;
mod agent_plugins;
mod agent_mcp_images;
mod agent_mcp_content;
mod agent_mcp_http;
mod agent_security;
mod agent_environment;
mod model;
mod agent_files;
mod agent_runtime;
mod agent_plan;
mod agent_plan_policy;
mod agent_tool_result;
mod agent_result_store;
mod agent_context_policy;
mod agent_tool_args;
mod agent_actions;
mod app_update;
mod auth;
mod certificate;
mod certificate_sync;
mod desktop_shortcut;
mod drive_sync;
mod fingerprints;
mod git_lock;
mod host;
mod host_actions;
mod host_cmd;
mod host_sync;
mod logging;
mod platform_dirs;
mod proxy;
mod repo;
mod repo_activity;
mod root_certificate;
mod single_instance;
mod ssh;
mod store;
mod sync;
mod sync_process;
mod tunnel;
mod web;
mod local_https;
mod socket_activation;
mod install_service;
mod websocket_tunnel;

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use auth::Auth;
use certificate::Certificate;
use host::Host;
use proxy::{ProxySettings, ProxyStatus};
use ssh::{ResolvedAuth, TerminalMsg};
use store::Store;
use tunnel::{Tunnel, TunnelInfo};
use uuid::Uuid;

pub(crate) struct AppState {
    pub(crate) store: Mutex<Store>,
    pub(crate) mcp_pool: std::sync::Arc<agent_mcp::ConnectionPool>,
    pub(crate) model_cancellations: Mutex<HashMap<String,tokio::sync::oneshot::Sender<()>>>,
    active_tunnels: Mutex<HashMap<String, tokio::sync::oneshot::Sender<()>>>,
    tunnel_diagnostics: Mutex<HashMap<String, tunnel::TunnelDiagnostic>>,
    active_terminals: Mutex<HashMap<String, TerminalHandle>>,
    proxy: Mutex<ProxyRuntime>,
    injected_proxies: Mutex<HashMap<String, InjectedHandle>>,
    pub(crate) data_dir: PathBuf,
}

pub(crate) trait EventSink: Send + Sync {
    fn emit_json(&self, event: &str, payload: serde_json::Value);
}

// Legacy command wrappers remain as private adapters around the shared core
// while the browser API is the only public runtime.  These lightweight types
// keep those wrappers independent of any desktop framework.
type State<'a, T> = &'a T;

#[derive(Clone)]
struct LegacyEventSink;

impl LegacyEventSink {
    fn emit<T: serde::Serialize>(&self, _event: &str, _payload: T) -> Result<(), String> {
        Ok(())
    }

    fn try_state<T>(&self) -> Option<&T> {
        None
    }
}

impl EventSink for LegacyEventSink {
    fn emit_json(&self, _event: &str, _payload: serde_json::Value) {}
}

pub(crate) fn emit_event<T: serde::Serialize>(sink: &dyn EventSink, event: &str, payload: &T) {
    if let Ok(payload) = serde_json::to_value(payload) {
        sink.emit_json(event, payload);
    }
}

fn create_app_state(data_dir: PathBuf) -> Result<AppState, Box<dyn std::error::Error>> {
    std::fs::create_dir_all(&data_dir)?;
    let keys_dir = data_dir.join("keys");
    std::fs::create_dir_all(&keys_dir)?;
    let store = Store::load(data_dir.join("data.sql"))?;
    agent::initialize(&store).map_err(err_box)?;
    if store.list_certificates().map_err(err_box)?.is_empty() {
        let cert = create_certificate(&keys_dir, &local_hostname()).map_err(err_box)?;
        store.add_certificate(&cert).map_err(err_box)?;
    }
    let proxy_settings = store.get_proxy_settings().unwrap_or_default();
    Ok(AppState {
        store: Mutex::new(store),
        mcp_pool: std::sync::Arc::new(agent_mcp::ConnectionPool::default()),
        model_cancellations: Mutex::new(HashMap::new()),
        active_tunnels: Mutex::new(HashMap::new()),
        tunnel_diagnostics: Mutex::new(HashMap::new()),
        active_terminals: Mutex::new(HashMap::new()),
        proxy: Mutex::new(ProxyRuntime {
            settings: proxy_settings,
            stop_tx: None,
        }),
        injected_proxies: Mutex::new(HashMap::new()),
        data_dir,
    })
}

/// Start the browser-based service.
pub fn run_web_from_args() -> Result<(), String> {
    if let Some(result) = install_service::handle() { return result; }
    let listeners=socket_activation::receive()?;
    // Update probes and the replacement helper must run alongside the live server.
    if let Some(result) = app_update::helper_mode() {
        return result;
    }
    match desktop_shortcut::ensure_exists() {
        Ok(Some(path)) => println!("已创建桌面快捷方式：{}", path.display()),
        Ok(None) => {}
        Err(error) => eprintln!("创建桌面快捷方式失败：{error}"),
    }
    let _instance_guard = match single_instance::acquire() {
        Ok(guard) => guard,
        Err(single_instance::AcquireError::AlreadyRunning) => {
            let url = web::home_url_from_args()?;
            open_url(url)?;
            return Ok(());
        }
        Err(error) => return Err(error.to_string()),
    };
    web::run_from_args(listeners)
}

struct InjectedHandle {
    /// `None` means the proxy was already present on the remote host and is
    /// owned by another connection, so this process must not stop it.
    stop_tx: Option<tokio::sync::oneshot::Sender<()>>,
    remote_port: u16,
    local_endpoint: String,
}

struct ProxyRuntime {
    settings: ProxySettings,
    stop_tx: Option<tokio::sync::oneshot::Sender<()>>,
}

struct TerminalHandle {
    input_tx: tokio::sync::mpsc::UnboundedSender<TerminalMsg>,
    cancel_tx: tokio::sync::oneshot::Sender<()>,
}

fn resolve_auth(store: &Store, auth: &Auth, data_dir: &Path) -> Result<ResolvedAuth, String> {
    match auth {
        Auth::Password { password } => Ok(ResolvedAuth::Password(password.clone())),
        Auth::Certificate { certificate_id } => {
            let cert = store.get_certificate(certificate_id)?;
            let key_path = resolve_key_path(data_dir, &cert.private_key_path);
            Ok(ResolvedAuth::Key(key_path.to_string_lossy().into_owned()))
        }
    }
}

/// Resolve a stored private-key path against the app data directory.
///
/// New keys are stored as absolute paths under `<data_dir>/keys/<id>`. Legacy
/// databases (from builds before the data dir change) stored relative paths
/// such as `config/keys/<id>`, so strip any leading `config` component and
/// join the remainder under the data directory.
pub(crate) fn resolve_key_path(data_dir: &Path, stored: &str) -> PathBuf {
    let path = Path::new(stored);
    if path.is_absolute() {
        path.to_path_buf()
    } else {
        let relative = path.strip_prefix("config").unwrap_or(path);
        data_dir.join(relative)
    }
}

fn create_certificate(keys_dir: &Path, name: &str) -> Result<Certificate, String> {
    let name = name.trim();
    if name.is_empty() {
        return Err("Certificate name is required".into());
    }
    let id = Uuid::new_v4().to_string();
    let private_path = keys_dir.join(&id);
    let public_key = ssh::generate_keypair(&private_path)?;
    Ok(Certificate {
        id,
        name: name.to_string(),
        private_key_path: private_path.to_string_lossy().into_owned(),
        public_key,
    })
}

fn import_certificate(
    keys_dir: &Path,
    name: &str,
    private_key: &str,
) -> Result<Certificate, String> {
    let name = name.trim();
    if name.is_empty() {
        return Err("Certificate name is required".into());
    }
    let id = Uuid::new_v4().to_string();
    let private_path = keys_dir.join(&id);
    let public_key = ssh::import_ed25519_keypair(&private_path, private_key)?;
    Ok(Certificate {
        id,
        name: name.to_string(),
        private_key_path: private_path.to_string_lossy().into_owned(),
        public_key,
    })
}

fn err_box(e: String) -> Box<dyn std::error::Error> {
    e.into()
}

/// Recursively copy a directory (used to migrate the legacy ./config dir).
fn copy_dir_all(src: &Path, dst: &Path) -> std::io::Result<()> {
    std::fs::create_dir_all(dst)?;
    for entry in std::fs::read_dir(src)? {
        let entry = entry?;
        let file_type = entry.file_type()?;
        let target = dst.join(entry.file_name());
        if file_type.is_dir() {
            copy_dir_all(&entry.path(), &target)?;
        } else {
            std::fs::copy(entry.path(), &target)?;
        }
    }
    Ok(())
}

// ---- hosts -----------------------------------------------------------------

fn list_hosts(state: State<'_, AppState>) -> Result<Vec<Host>, String> {
    let store = state.store.lock().map_err(|e| e.to_string())?;
    store.list_hosts()
}

async fn add_host(state: State<'_, AppState>, mut host: Host) -> Result<Host, String> {
    if host.id.is_empty() {
        host.id = Uuid::new_v4().to_string();
    }
    // Hosts created from the UI are always owned by the current user.
    host.owned = true;
    host.validate()?;
    {
        let store = state.store.lock().map_err(|e| e.to_string())?;
        store.add_host(&host)?;
    }
    // Best-effort push to the server when logged in.
    if let Ok(remote_id) = push_host_to_server(&state, &host).await {
        host.remote_id = remote_id;
    }
    Ok(host)
}

async fn update_host(state: State<'_, AppState>, mut host: Host) -> Result<(), String> {
    host.validate()?;
    // Only locally-defined hosts can be edited. The form does not carry
    // remote_id or owned; preserve them from the stored record so editing a
    // synced host does not detach it from the server copy.
    {
        let store = state.store.lock().map_err(|e| e.to_string())?;
        let existing = store.get_host(&host.id)?;
        if !existing.owned {
            return Err("该主机不是自己创建的，无法编辑".into());
        }
        host.remote_id = existing.remote_id;
        host.owned = existing.owned;
    }
    {
        let store = state.store.lock().map_err(|e| e.to_string())?;
        store.update_host(&host)?;
    }
    let _ = push_host_to_server(&state, &host).await;
    Ok(())
}

async fn delete_host(state: State<'_, AppState>, id: String) -> Result<(), String> {
    let host = {
        let store = state.store.lock().map_err(|e| e.to_string())?;
        store.get_host(&id)?
    };
    if !host.owned {
        return Err("只能删除自己创建的主机".into());
    }
    let remote_id = host.remote_id.clone();
    if let Some(handle) = state
        .injected_proxies
        .lock()
        .map_err(|e| e.to_string())?
        .remove(&id)
    {
        if let Some(stop_tx) = handle.stop_tx {
            let _ = stop_tx.send(());
        }
    }
    {
        let store = state.store.lock().map_err(|e| e.to_string())?;
        store.delete_host(&id)?;
    }
    if !remote_id.is_empty() {
        let _ = delete_remote_host(&state, &remote_id).await;
    }
    Ok(())
}

async fn ssh_execute(
    state: State<'_, AppState>,
    host_id: String,
    command: String,
) -> Result<ssh::ExecOutput, String> {
    let data_dir = state.data_dir.clone();
    let (host, auth) = {
        let store = state.store.lock().map_err(|e| e.to_string())?;
        let host = store.get_host(&host_id)?;
        let auth = resolve_auth(&store, &host.auth, &data_dir)?;
        (host, auth)
    };
    ssh::execute(&host, &command, &auth).await
}

#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct HostEnvCheck {
    allow_tcp_forwarding: String,
    ssh_changed: bool,
    ssh_message: String,
    port: u16,
    firewall: String,
    firewall_changed: bool,
    firewall_message: String,
    /// Combined summary shown in the button title.
    message: String,
}

async fn check_host_env(
    state: State<'_, AppState>,
    host_id: String,
) -> Result<HostEnvCheck, String> {
    check_host_env_core(&state, &host_id).await
}

async fn check_host_env_core(state: &AppState, host_id: &str) -> Result<HostEnvCheck, String> {
    // 1) Fix sshd TCP forwarding (existing behaviour).
    let out = ssh_run(state, host_id, host_actions::wrap_check_ssh_env_command()).await?;
    // The script restarts sshd in the background, so the channel may be
    // dropped before an exit status is reported; rely on the marker line.
    let ssh = host_actions::parse_check_ssh_env(&out.stdout)?;
    if ssh.status != "ok" {
        return Err(if ssh.message.is_empty() {
            "环境检查失败".to_string()
        } else {
            ssh.message.clone()
        });
    }

    // 2) Open the cangling-update listen port in the host firewall so the
    //    master can reach this node over HTTP (check cluster / account sync).
    let probe = run_probe(state, host_id).await?;
    let port = host_actions::console_remote_port(probe.port);
    let (stored_role, peers) = {
        let store = state.store.lock().map_err(|e| e.to_string())?;
        let selected = store.get_host(&host_id)?;
        let catalog = selected.catalog.trim();
        let peers = store
            .list_hosts()?
            .into_iter()
            .filter(|host| host.id != host_id && host.catalog.trim() == catalog)
            .map(|host| host.hostname)
            .filter(|hostname| !hostname.trim().is_empty())
            .collect::<Vec<_>>()
            .join(",");
        (selected.update_role, peers)
    };
    let role = if probe.role.trim().is_empty() {
        stored_role.as_str()
    } else {
        probe.role.as_str()
    };
    let out = ssh_run(
        &state,
        &host_id,
        host_actions::wrap_fix_firewall_command(port, role, &peers),
    )
    .await?;
    let fw = host_actions::parse_fix_firewall(&out.stdout)?;
    if fw.status == "error" {
        return Err(if fw.message.is_empty() {
            "端口开放失败".to_string()
        } else {
            fw.message.clone()
        });
    }

    let message = format!("{}；{}", ssh.message, fw.message);
    Ok(HostEnvCheck {
        allow_tcp_forwarding: ssh.allow_tcp_forwarding,
        ssh_changed: ssh.changed,
        ssh_message: ssh.message,
        port: fw.port,
        firewall: fw.firewall,
        firewall_changed: fw.changed,
        firewall_message: fw.message,
        message,
    })
}

// ---- external links -------------------------------------------------------

/// Open an http/https link in the system default browser.
fn open_url(url: String) -> Result<(), String> {
    if !(url.starts_with("http://") || url.starts_with("https://")) {
        return Err("仅支持 http/https 链接".into());
    }
    let status = open_with_command(&url)?;
    if !status.success() {
        return Err("浏览器未能打开链接".into());
    }
    Ok(())
}

/// Open a local directory in the operating system's default file manager.
fn open_local_path(path: String) -> Result<(), String> {
    let path = PathBuf::from(path);
    if !path.is_dir() {
        return Err(format!("目录不存在：{}", path.display()));
    }
    open_directory(&path)
}

#[cfg(target_os = "windows")]
fn open_directory(path: &Path) -> Result<(), String> {
    use std::ffi::c_void;
    use std::os::windows::ffi::OsStrExt;
    #[link(name = "shell32")]
    unsafe extern "system" {
        fn ShellExecuteW(
            window: *mut c_void,
            operation: *const u16,
            file: *const u16,
            parameters: *const u16,
            directory: *const u16,
            show: i32,
        ) -> *mut c_void;
    }
    let operation: Vec<u16> = "open".encode_utf16().chain(Some(0)).collect();
    let path: Vec<u16> = path.as_os_str().encode_wide().chain(Some(0)).collect();
    #[link(name = "ole32")]
    unsafe extern "system" {
        fn CoInitializeEx(reserved: *mut c_void, flags: u32) -> i32;
        fn CoUninitialize();
    }
    // The HTTP worker may have a different COM apartment. Use a dedicated STA
    // for Shell extensions, including Explorer folder activation on Windows 7.
    std::thread::spawn(move || {
        let initialized = unsafe { CoInitializeEx(std::ptr::null_mut(), 2 | 4) };
        if initialized < 0 {
            return Err(format!(
                "无法初始化 Windows Shell（HRESULT {initialized:#x}）"
            ));
        }
        let result = unsafe {
            ShellExecuteW(
                std::ptr::null_mut(),
                operation.as_ptr(),
                path.as_ptr(),
                std::ptr::null(),
                std::ptr::null(),
                1,
            )
        } as isize;
        unsafe {
            CoUninitialize();
        }
        if result <= 32 {
            return Err(format!("Windows 无法打开目录（Shell 错误码 {result}）"));
        }
        Ok(())
    })
    .join()
    .map_err(|_| "Windows 目录打开线程异常".to_string())?
}

#[cfg(not(target_os = "windows"))]
fn open_directory(path: &Path) -> Result<(), String> {
    let status = open_path_with_command(path)?;
    if !status.success() {
        return Err("文件管理器未能打开该目录".into());
    }
    Ok(())
}

#[cfg(target_os = "macos")]
fn open_path_with_command(path: &Path) -> Result<std::process::ExitStatus, String> {
    std::process::Command::new("open")
        .arg(path)
        .status()
        .map_err(|e| format!("无法打开文件管理器：{e}"))
}

#[cfg(all(unix, not(target_os = "macos")))]
fn open_path_with_command(path: &Path) -> Result<std::process::ExitStatus, String> {
    host_cmd::command("xdg-open")
        .arg(path)
        .status()
        .map_err(|e| format!("无法打开文件管理器：{e}"))
}

#[cfg(target_os = "windows")]
fn open_with_command(url: &str) -> Result<std::process::ExitStatus, String> {
    std::process::Command::new("cmd")
        .args(["/C", "start", "", url])
        .status()
        .map_err(|e| format!("无法打开浏览器: {e}"))
}

#[cfg(target_os = "macos")]
fn open_with_command(url: &str) -> Result<std::process::ExitStatus, String> {
    std::process::Command::new("open")
        .arg(url)
        .status()
        .map_err(|e| format!("无法打开浏览器: {e}"))
}

#[cfg(all(unix, not(target_os = "macos")))]
fn open_with_command(url: &str) -> Result<std::process::ExitStatus, String> {
    host_cmd::command("xdg-open")
        .arg(url)
        .status()
        .map_err(|e| format!("无法打开浏览器: {e}"))
}

// ---- tunnels ---------------------------------------------------------------

fn list_tunnels(state: State<'_, AppState>) -> Result<Vec<TunnelInfo>, String> {
    let tunnels = {
        let store = state.store.lock().map_err(|e| e.to_string())?;
        store.list_tunnels()?
    };
    let active = state.active_tunnels.lock().map_err(|e| e.to_string())?;
    Ok(tunnels
        .into_iter()
        .map(|tunnel| {
            let is_active = active.contains_key(&tunnel.id);
            TunnelInfo {
                tunnel,
                active: is_active,
                diagnostic: None,
            }
        })
        .collect())
}

async fn add_tunnel(state: State<'_, AppState>, mut tunnel: Tunnel) -> Result<Tunnel, String> {
    if tunnel.id.is_empty() {
        tunnel.id = Uuid::new_v4().to_string();
    }
    tunnel.validate()?;
    {
        let store = state.store.lock().map_err(|e| e.to_string())?;
        tunnel.user_id = store
            .get_setting(sync::SETTING_USER_ID)?
            .and_then(|value| value.parse().ok())
            .unwrap_or_default();
        store.add_tunnel(&tunnel)?;
    }
    if tunnel.tunnel_type == "ssh" {
        if let Ok((remote_id, user_id)) = push_tunnel_to_server(&state, &tunnel).await {
            tunnel.remote_id = remote_id;
            tunnel.user_id = user_id;
        }
    }
    Ok(tunnel)
}

async fn update_tunnel(state: State<'_, AppState>, mut tunnel: Tunnel) -> Result<(), String> {
    tunnel.validate()?;
    {
        let store = state.store.lock().map_err(|e| e.to_string())?;
        let existing = store.get_tunnel(&tunnel.id)?;
        tunnel.remote_id = existing.remote_id;
        tunnel.user_id = existing.user_id;
        store.update_tunnel(&tunnel)?;
        store.set_setting(&tunnel_dirty_key(&tunnel.id), "1")?;
    }
    Ok(())
}

async fn delete_tunnel(state: State<'_, AppState>, id: String) -> Result<(), String> {
    let tunnel = {
        let store = state.store.lock().map_err(|e| e.to_string())?;
        store.get_tunnel(&id)?
    };
    if let Some(tx) = state
        .active_tunnels
        .lock()
        .map_err(|e| e.to_string())?
        .remove(&id)
    {
        let _ = tx.send(());
    }
    {
        let store = state.store.lock().map_err(|e| e.to_string())?;
        store.delete_tunnel(&id)?;
    }
    if !tunnel.remote_id.is_empty() {
        let _ = delete_remote_tunnel(&state, &tunnel.remote_id).await;
    }
    Ok(())
}

fn parse_ssh_command(command: String) -> Result<Tunnel, String> {
    tunnel::parse_ssh_command(&command)
}

async fn tunnel_connect(
    app: LegacyEventSink,
    state: State<'_, AppState>,
    tunnel_id: String,
) -> Result<(), String> {
    {
        let active = state.active_tunnels.lock().map_err(|e| e.to_string())?;
        if active.contains_key(&tunnel_id) {
            return Err("Tunnel is already connected".into());
        }
    }

    let data_dir = state.data_dir.clone();
    let (tunnel, auth) = {
        let store = state.store.lock().map_err(|e| e.to_string())?;
        let tunnel = store.get_tunnel(&tunnel_id)?;
        let auth = resolve_auth(&store, &tunnel.auth, &data_dir)?;
        (tunnel, auth)
    };

    if tunnel.tunnel_type == "websocket" {
        let key_path = match &auth {
            ResolvedAuth::Key(path) => path.clone(),
            ResolvedAuth::Password(_) => {
                return Err("WebSocket tunnel requires certificate authentication".into());
            }
        };
        let established = websocket_tunnel::establish(&tunnel, &key_path, None).await?;
        let (tx, rx) = tokio::sync::oneshot::channel::<()>();
        {
            let mut active = state.active_tunnels.lock().map_err(|e| e.to_string())?;
            if active.contains_key(&tunnel_id) {
                return Err("Tunnel is already connected".into());
            }
            active.insert(tunnel_id.clone(), tx);
        }
        let app2 = app.clone();
        let id = tunnel_id.clone();
        tokio::spawn(async move {
            websocket_tunnel::accept_loop(established, rx).await;
            if let Some(st) = app2.try_state::<AppState>() {
                if let Ok(mut active) = st.active_tunnels.lock() {
                    active.remove(&id);
                }
            }
            let _ = app2.emit("tunnel-stopped", &id);
        });
        return Ok(());
    }

    if tunnel.direction == "remote" {
        let established = ssh::establish_reverse_tunnel(&tunnel, &auth).await?;
        let (tx, rx) = tokio::sync::oneshot::channel::<()>();
        {
            let mut active = state.active_tunnels.lock().map_err(|e| e.to_string())?;
            if active.contains_key(&tunnel_id) {
                return Err("Tunnel is already connected".into());
            }
            active.insert(tunnel_id.clone(), tx);
        }
        let app2 = app.clone();
        let id = tunnel_id.clone();
        tokio::spawn(async move {
            ssh::hold_inject(established, rx).await;
            if let Some(st) = app2.try_state::<AppState>() {
                if let Ok(mut active) = st.active_tunnels.lock() {
                    active.remove(&id);
                }
            }
            let _ = app2.emit("tunnel-stopped", &id);
        });
        return Ok(());
    }

    let established = ssh::establish_tunnel(&tunnel, &auth).await?;

    let (tx, rx) = tokio::sync::oneshot::channel::<()>();

    {
        let mut active = state.active_tunnels.lock().map_err(|e| e.to_string())?;
        if active.contains_key(&tunnel_id) {
            return Err("Tunnel is already connected".into());
        }
        active.insert(tunnel_id.clone(), tx);
    }

    let remote_host = tunnel.remote_host.clone();
    let remote_port = tunnel.remote_port;
    let app2 = app.clone();
    let id = tunnel_id.clone();

    tokio::spawn(async move {
        ssh::accept_loop(established, remote_host, remote_port, rx).await;

        if let Some(st) = app2.try_state::<AppState>() {
            if let Ok(mut active) = st.active_tunnels.lock() {
                active.remove(&id);
            }
        }
        let _ = app2.emit("tunnel-stopped", &id);
    });

    Ok(())
}

fn tunnel_disconnect(state: State<'_, AppState>, tunnel_id: String) -> Result<(), String> {
    let mut active = state.active_tunnels.lock().map_err(|e| e.to_string())?;
    match active.remove(&tunnel_id) {
        Some(tx) => {
            let _ = tx.send(());
            Ok(())
        }
        None => Err("Tunnel is not connected".into()),
    }
}

// ---- terminals -------------------------------------------------------------

async fn start_terminal(
    app: LegacyEventSink,
    state: State<'_, AppState>,
    host_id: String,
    cols: u32,
    rows: u32,
) -> Result<String, String> {
    let data_dir = state.data_dir.clone();
    let (host, auth) = {
        let store = state.store.lock().map_err(|e| e.to_string())?;
        let host = store.get_host(&host_id)?;
        let auth = resolve_auth(&store, &host.auth, &data_dir)?;
        (host, auth)
    };

    let pty = ssh::open_pty(&host, &auth, cols, rows).await?;

    let term_id = Uuid::new_v4().to_string();
    let (input_tx, input_rx) = tokio::sync::mpsc::unbounded_channel::<TerminalMsg>();
    let (cancel_tx, cancel_rx) = tokio::sync::oneshot::channel::<()>();

    {
        let mut terms = state.active_terminals.lock().map_err(|e| e.to_string())?;
        terms.insert(
            term_id.clone(),
            TerminalHandle {
                input_tx,
                cancel_tx,
            },
        );
    }

    let app2 = app.clone();
    let id = term_id.clone();
    tokio::spawn(async move {
        ssh::terminal_loop(pty, input_rx, cancel_rx, app2.clone(), id.clone()).await;

        if let Some(st) = app2.try_state::<AppState>() {
            if let Ok(mut terms) = st.active_terminals.lock() {
                terms.remove(&id);
            }
        }
        let _ = app2.emit("terminal-closed", &id);
    });

    Ok(term_id)
}

fn terminal_input(state: State<'_, AppState>, term_id: String, data: String) -> Result<(), String> {
    let terms = state.active_terminals.lock().map_err(|e| e.to_string())?;
    match terms.get(&term_id) {
        Some(handle) => handle
            .input_tx
            .send(TerminalMsg::Input(data.into_bytes()))
            .map_err(|e| e.to_string()),
        None => Err("Terminal session not found".into()),
    }
}

fn terminal_resize(
    state: State<'_, AppState>,
    term_id: String,
    cols: u32,
    rows: u32,
) -> Result<(), String> {
    let terms = state.active_terminals.lock().map_err(|e| e.to_string())?;
    match terms.get(&term_id) {
        Some(handle) => handle
            .input_tx
            .send(TerminalMsg::Resize(cols, rows))
            .map_err(|e| e.to_string()),
        None => Err("Terminal session not found".into()),
    }
}

fn terminal_close(state: State<'_, AppState>, term_id: String) -> Result<(), String> {
    let mut terms = state.active_terminals.lock().map_err(|e| e.to_string())?;
    match terms.remove(&term_id) {
        Some(handle) => {
            let _ = handle.cancel_tx.send(());
            Ok(())
        }
        None => Err("Terminal session not found".into()),
    }
}

// ---- certificates ----------------------------------------------------------

fn list_certificates(state: State<'_, AppState>) -> Result<Vec<Certificate>, String> {
    let store = state.store.lock().map_err(|e| e.to_string())?;
    store.list_certificates()
}

fn add_certificate(state: State<'_, AppState>, name: String) -> Result<Certificate, String> {
    let keys_dir = state.data_dir.join("keys");
    let cert = create_certificate(&keys_dir, &name)?;
    let store = state.store.lock().map_err(|e| e.to_string())?;
    store.add_certificate(&cert)?;
    Ok(cert)
}

fn import_private_key(
    state: State<'_, AppState>,
    name: String,
    private_key: String,
) -> Result<Certificate, String> {
    let keys_dir = state.data_dir.join("keys");
    let cert = import_certificate(&keys_dir, &name, &private_key)?;
    let store = state.store.lock().map_err(|e| e.to_string())?;
    if let Err(error) = store.add_certificate(&cert) {
        let key_path = resolve_key_path(&state.data_dir, &cert.private_key_path);
        let _ = std::fs::remove_file(&key_path);
        let _ = std::fs::remove_file(key_path.with_extension("pub"));
        return Err(error);
    }
    Ok(cert)
}

fn update_certificate_name(
    state: State<'_, AppState>,
    id: String,
    name: String,
) -> Result<Certificate, String> {
    let name = name.trim();
    if name.is_empty() {
        return Err("Certificate name is required".into());
    }
    let store = state.store.lock().map_err(|e| e.to_string())?;
    store.update_certificate_name(&id, name)?;
    store.get_certificate(&id)
}

fn local_hostname() -> String {
    std::fs::read_to_string("/etc/hostname")
        .ok()
        .and_then(|value| value.lines().next().map(str::trim).map(str::to_string))
        .filter(|value| !value.is_empty())
        .or_else(|| {
            std::env::var("HOSTNAME")
                .ok()
                .filter(|value| !value.trim().is_empty())
        })
        .unwrap_or_else(|| "Local Certificate".into())
}

fn delete_certificate(state: State<'_, AppState>, id: String) -> Result<(), String> {
    let cert = {
        let store = state.store.lock().map_err(|e| e.to_string())?;
        store.get_certificate(&id)?
    };
    {
        let store = state.store.lock().map_err(|e| e.to_string())?;
        store.delete_certificate(&id)?;
    }
    let key_path = resolve_key_path(&state.data_dir, &cert.private_key_path);
    let _ = std::fs::remove_file(&key_path);
    let _ = std::fs::remove_file(format!("{}.pub", key_path.display()));
    Ok(())
}

// ---- proxy -----------------------------------------------------------------

fn persist_proxy(state: &AppState, settings: &ProxySettings) -> Result<(), String> {
    let store = state.store.lock().map_err(|e| e.to_string())?;
    store.save_proxy_settings(settings)
}

fn stop_local_locked(runtime: &mut ProxyRuntime) {
    if let Some(tx) = runtime.stop_tx.take() {
        let _ = tx.send(());
    }
}

fn current_proxy_status(state: &AppState) -> Result<ProxyStatus, String> {
    let runtime = state.proxy.lock().map_err(|e| e.to_string())?;
    let running = runtime.stop_tx.is_some();
    Ok(ProxyStatus::from_settings(&runtime.settings, running))
}

fn apply_probe(settings: &mut ProxySettings, probe: proxy::ProbeResult) {
    settings.last_reachable = probe.reachable;
    settings.last_http = probe.http;
    settings.last_socks5 = probe.socks5;
    settings.last_message = probe.message;
    settings.last_checked_at = proxy::now_unix();
}

fn usable_local_proxy(state: &AppState) -> Result<(String, u16, String), String> {
    let status = current_proxy_status(state)?;
    if !status.enabled || !status.reachable || !(status.http || status.socks5) {
        return Err("请先在「代理」面板启用并检测可用的代理".into());
    }
    if status.port == 0 {
        return Err("代理端口无效".into());
    }
    Ok((status.host, status.port, status.endpoint))
}

/// Reuse a known-good proxy, otherwise probe saved settings then 127.0.0.1:7890.
async fn ensure_usable_proxy(
    app: &LegacyEventSink,
    state: &AppState,
) -> Result<(String, u16, String), String> {
    if let Ok(ok) = usable_local_proxy(state) {
        return Ok(ok);
    }

    let (saved_host, saved_port, saved_mode, running) = {
        let runtime = state.proxy.lock().map_err(|e| e.to_string())?;
        let host = if runtime.settings.mode == "local" || runtime.settings.host.trim().is_empty() {
            "127.0.0.1".to_string()
        } else {
            runtime.settings.host.clone()
        };
        (
            host,
            runtime.settings.port,
            runtime.settings.mode.clone(),
            runtime.stop_tx.is_some(),
        )
    };

    let mut candidates: Vec<(String, u16, String, bool)> = Vec::new();
    if saved_port != 0 {
        candidates.push((saved_host.clone(), saved_port, saved_mode.clone(), running));
    }
    if saved_host != "127.0.0.1" || saved_port != 7890 {
        candidates.push(("127.0.0.1".to_string(), 7890, "existing".to_string(), false));
    }
    if candidates.is_empty() {
        candidates.push(("127.0.0.1".to_string(), 7890, "existing".to_string(), false));
    }

    let mut tried = HashSet::new();
    for (host, port, mode, is_running) in candidates {
        if !tried.insert((host.clone(), port)) {
            continue;
        }
        let probe = proxy::probe_proxy(&host, port).await;
        if !(probe.reachable && (probe.http || probe.socks5)) {
            continue;
        }
        let keep_local = mode == "local" && is_running;
        let mut settings = ProxySettings {
            mode: if keep_local {
                "local".into()
            } else {
                "existing".into()
            },
            host: host.clone(),
            port,
            enabled: true,
            ..Default::default()
        };
        apply_probe(&mut settings, probe);
        if settings.last_message.is_empty() {
            settings.last_message = format!("已检测到代理 {host}:{port}");
        }
        {
            let mut runtime = state.proxy.lock().map_err(|e| e.to_string())?;
            runtime.settings = settings.clone();
        }
        persist_proxy(state, &settings)?;
        let status = current_proxy_status(state)?;
        let _ = app.emit("proxy-status", &status);
        return Ok((host, port, status.endpoint));
    }

    Err("未检测到可用代理，请先在「代理」面板启用并检测".into())
}

/// Live reverse-forward (`ssh -N -R`) of the local proxy onto a host.
#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct ProxyInjection {
    host_id: String,
    active: bool,
    remote_port: u16,
    local_endpoint: String,
}

fn get_proxy_status(state: State<'_, AppState>) -> Result<ProxyStatus, String> {
    current_proxy_status(&state)
}

async fn start_local_proxy(
    app: LegacyEventSink,
    state: State<'_, AppState>,
    port: u16,
) -> Result<ProxyStatus, String> {
    proxy::validate_port(port)?;

    {
        let mut runtime = state.proxy.lock().map_err(|e| e.to_string())?;
        stop_local_locked(&mut runtime);
    }

    let listener = proxy::bind_local(port).await?;
    let (tx, rx) = tokio::sync::oneshot::channel::<()>();
    tokio::spawn(async move {
        proxy::accept_loop(listener, rx).await;
    });

    let probe = proxy::probe_proxy("127.0.0.1", port).await;
    let mut settings = ProxySettings {
        mode: "local".into(),
        host: "127.0.0.1".into(),
        port,
        enabled: true,
        ..Default::default()
    };
    apply_probe(&mut settings, probe);
    if settings.last_message.is_empty() {
        settings.last_message = format!("本机混合代理已启动 0.0.0.0:{port}");
    }

    {
        let mut runtime = state.proxy.lock().map_err(|e| e.to_string())?;
        runtime.settings = settings.clone();
        runtime.stop_tx = Some(tx);
    }
    persist_proxy(&state, &settings)?;
    let status = current_proxy_status(&state)?;
    let _ = app.emit("proxy-status", &status);
    Ok(status)
}

async fn use_existing_proxy(
    app: LegacyEventSink,
    state: State<'_, AppState>,
    host: String,
    port: u16,
) -> Result<ProxyStatus, String> {
    let host = host.trim().to_string();
    proxy::validate_host(&host)?;
    proxy::validate_port(port)?;

    {
        let mut runtime = state.proxy.lock().map_err(|e| e.to_string())?;
        stop_local_locked(&mut runtime);
    }

    let probe = proxy::probe_proxy(&host, port).await;
    let mut settings = ProxySettings {
        mode: "existing".into(),
        host: host.clone(),
        port,
        enabled: probe.reachable && (probe.http || probe.socks5),
        ..Default::default()
    };
    apply_probe(&mut settings, probe);
    if !settings.enabled && settings.last_message.is_empty() {
        settings.last_message = "已有代理不可用".into();
    }

    {
        let mut runtime = state.proxy.lock().map_err(|e| e.to_string())?;
        runtime.settings = settings.clone();
        runtime.stop_tx = None;
    }
    persist_proxy(&state, &settings)?;
    let status = current_proxy_status(&state)?;
    let _ = app.emit("proxy-status", &status);
    Ok(status)
}

async fn check_proxy(
    app: LegacyEventSink,
    state: State<'_, AppState>,
) -> Result<ProxyStatus, String> {
    let (mode, host, port, enabled) = {
        let runtime = state.proxy.lock().map_err(|e| e.to_string())?;
        (
            runtime.settings.mode.clone(),
            if runtime.settings.mode == "local" {
                "127.0.0.1".to_string()
            } else {
                runtime.settings.host.clone()
            },
            runtime.settings.port,
            runtime.settings.enabled,
        )
    };

    if port == 0 || mode.is_empty() {
        return current_proxy_status(&state);
    }

    let probe = proxy::probe_proxy(&host, port).await;
    let settings = {
        let mut runtime = state.proxy.lock().map_err(|e| e.to_string())?;
        apply_probe(&mut runtime.settings, probe);
        if mode == "existing" {
            runtime.settings.enabled = runtime.settings.last_reachable
                && (runtime.settings.last_http || runtime.settings.last_socks5);
        } else if enabled && mode == "local" && runtime.stop_tx.is_none() {
            runtime.settings.enabled = false;
            if runtime.settings.last_message.is_empty() {
                runtime.settings.last_message = "本机代理未在运行".into();
            }
        }
        runtime.settings.clone()
    };
    persist_proxy(&state, &settings)?;
    let status = current_proxy_status(&state)?;
    let _ = app.emit("proxy-status", &status);
    Ok(status)
}

fn stop_proxy(app: LegacyEventSink, state: State<'_, AppState>) -> Result<ProxyStatus, String> {
    let settings = {
        let mut runtime = state.proxy.lock().map_err(|e| e.to_string())?;
        stop_local_locked(&mut runtime);
        runtime.settings.enabled = false;
        runtime.settings.last_reachable = false;
        runtime.settings.last_http = false;
        runtime.settings.last_socks5 = false;
        runtime.settings.last_message = "已停止".into();
        runtime.settings.last_checked_at = proxy::now_unix();
        runtime.settings.clone()
    };
    persist_proxy(&state, &settings)?;
    let status = current_proxy_status(&state)?;
    let _ = app.emit("proxy-status", &status);
    Ok(status)
}

fn list_proxy_injections(state: State<'_, AppState>) -> Result<Vec<ProxyInjection>, String> {
    let injected = state.injected_proxies.lock().map_err(|e| e.to_string())?;
    Ok(injected
        .iter()
        .map(|(host_id, handle)| ProxyInjection {
            host_id: host_id.clone(),
            active: true,
            remote_port: handle.remote_port,
            local_endpoint: handle.local_endpoint.clone(),
        })
        .collect())
}

async fn inject_proxy(
    app: LegacyEventSink,
    state: State<'_, AppState>,
    host_id: String,
) -> Result<ProxyInjection, String> {
    {
        let injected = state.injected_proxies.lock().map_err(|e| e.to_string())?;
        if injected.contains_key(&host_id) {
            return Err("代理已注入该主机".into());
        }
    }

    let (local_host, local_port, local_endpoint) = ensure_usable_proxy(&app, &state).await?;
    let data_dir = state.data_dir.clone();
    let (host, auth) = {
        let store = state.store.lock().map_err(|e| e.to_string())?;
        let host = store.get_host(&host_id)?;
        let auth = resolve_auth(&store, &host.auth, &data_dir)?;
        (host, auth)
    };

    let remote_port = host.inject_remote_port_or_default();
    let established =
        match ssh::establish_inject(&host, &auth, &local_host, local_port, remote_port).await {
            Ok(established) => established,
            Err(inject_error) => {
                // The configured port can be owned by a previous app instance or
                // another SSH tunnel. Verify the real remote endpoint before
                // reporting that no proxy is injected.
                if fetch_latest_version(&state, &host_id, remote_port)
                    .await
                    .is_ok()
                {
                    let info = ProxyInjection {
                        host_id: host_id.clone(),
                        active: true,
                        remote_port,
                        local_endpoint: "远端现有代理".into(),
                    };
                    state
                        .injected_proxies
                        .lock()
                        .map_err(|e| e.to_string())?
                        .insert(
                            host_id,
                            InjectedHandle {
                                stop_tx: None,
                                remote_port,
                                local_endpoint: info.local_endpoint.clone(),
                            },
                        );
                    let _ = app.emit("proxy-injection", &info);
                    return Ok(info);
                }
                return Err(inject_error);
            }
        };

    let (tx, rx) = tokio::sync::oneshot::channel::<()>();
    {
        let mut injected = state.injected_proxies.lock().map_err(|e| e.to_string())?;
        if injected.contains_key(&host_id) {
            return Err("代理已注入该主机".into());
        }
        injected.insert(
            host_id.clone(),
            InjectedHandle {
                stop_tx: Some(tx),
                remote_port,
                local_endpoint: local_endpoint.clone(),
            },
        );
    }

    let app2 = app.clone();
    let id = host_id.clone();
    tokio::spawn(async move {
        ssh::hold_inject(established, rx).await;
        if let Some(st) = app2.try_state::<AppState>() {
            if let Ok(mut injected) = st.injected_proxies.lock() {
                injected.remove(&id);
            }
        }
        let _ = app2.emit(
            "proxy-injection",
            ProxyInjection {
                host_id: id,
                active: false,
                remote_port,
                local_endpoint: String::new(),
            },
        );
    });

    let info = ProxyInjection {
        host_id,
        active: true,
        remote_port,
        local_endpoint,
    };
    let _ = app.emit("proxy-injection", &info);
    Ok(info)
}

fn require_injected(state: &AppState, host_id: &str) -> Result<u16, String> {
    let injected = state.injected_proxies.lock().map_err(|e| e.to_string())?;
    match injected.get(host_id) {
        Some(handle) => Ok(handle.remote_port),
        None => Err("请先注入代理，下载走远程已注入的代理端口".into()),
    }
}

async fn ssh_run(
    state: &AppState,
    host_id: &str,
    command: String,
) -> Result<ssh::ExecOutput, String> {
    let data_dir = state.data_dir.clone();
    let (host, auth) = {
        let store = state.store.lock().map_err(|e| e.to_string())?;
        let host = store.get_host(host_id)?;
        let auth = resolve_auth(&store, &host.auth, &data_dir)?;
        (host, auth)
    };
    ssh::execute(&host, &command, &auth).await
}

#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct UpdateApplyProgress {
    host_id: String,
    phase: String,
    message: String,
    pct: u8,
}

async fn ssh_run_apply_progress(
    app: std::sync::Arc<dyn EventSink>,
    state: &AppState,
    host_id: &str,
    command: String,
) -> Result<ssh::ExecOutput, String> {
    let data_dir = state.data_dir.clone();
    let (host, auth) = {
        let store = state.store.lock().map_err(|e| e.to_string())?;
        let host = store.get_host(host_id)?;
        let auth = resolve_auth(&store, &host.auth, &data_dir)?;
        (host, auth)
    };
    let app = app.clone();
    let hid = host_id.to_string();
    let mut last_emit = std::time::Instant::now() - std::time::Duration::from_secs(1);
    ssh::execute_streaming(&host, &command, &auth, move |line| {
        let Some(p) = host_actions::parse_apply_progress_line(line) else {
            return;
        };
        let now = std::time::Instant::now();
        if p.phase == "download"
            && p.pct < 100
            && now.duration_since(last_emit) < std::time::Duration::from_millis(200)
        {
            return;
        }
        last_emit = now;
        emit_event(
            app.as_ref(),
            "cangling-update-progress",
            &UpdateApplyProgress {
                host_id: hid.clone(),
                phase: p.phase,
                message: p.message,
                pct: p.pct,
            },
        );
    })
    .await
}

async fn run_probe(state: &AppState, host_id: &str) -> Result<host_actions::UpdateProbe, String> {
    let out = ssh_run(state, host_id, host_actions::wrap_probe_command()).await?;
    if out.exit_status != 0 {
        return Err(format!(
            "probe failed (exit {}): {}",
            out.exit_status,
            out.stderr.trim()
        ));
    }
    host_actions::parse_probe(&out.stdout)
}

async fn fetch_latest_version(
    state: &AppState,
    host_id: &str,
    remote_port: u16,
) -> Result<String, String> {
    let cmd = host_actions::wrap_check_command(&host_actions::inject_proxy_url(remote_port));
    let out = ssh_run(state, host_id, cmd).await?;
    if out.exit_status != 0 {
        return Err(format!(
            "version check failed (exit {}): {}",
            out.exit_status,
            out.stderr.trim()
        ));
    }
    host_actions::parse_latest_version(&out.stdout)
}

async fn probe_cangling_update(
    state: State<'_, AppState>,
    host_id: String,
) -> Result<host_actions::UpdateProbe, String> {
    probe_cangling_update_core(&state, &host_id).await
}

async fn probe_cangling_update_core(
    state: &AppState,
    host_id: &str,
) -> Result<host_actions::UpdateProbe, String> {
    let mut probe = run_probe(state, host_id).await?;
    let local_package = repo::local_cangling_update_package(&state.data_dir, &probe.arch);
    match local_package {
        Ok(Some(package)) => {
            probe.local_package_available = true;
            probe.update_source = "local".into();
            probe.latest = if package.version.is_empty() {
                "本地仓库版本".into()
            } else {
                package.version
            };
            if probe.installed {
                if probe.latest == "本地仓库版本" || probe.version.trim().is_empty() {
                    probe.version_error = "本地仓库包缺少可比较的版本信息".into();
                } else {
                    probe.update_available = host_actions::is_newer(&probe.latest, &probe.version);
                }
            }
        }
        Ok(None) if probe.installed && probe.supported => {
            if let Ok(remote_port) = require_injected(state, host_id) {
                match fetch_latest_version(state, host_id, remote_port).await {
                    Ok(latest) => {
                        probe.latest = latest.clone();
                        probe.update_available = host_actions::is_newer(&latest, &probe.version);
                        probe.update_source = "server".into();
                    }
                    Err(e) => probe.version_error = e,
                }
            }
        }
        Ok(None) => {}
        Err(error) => probe.version_error = error,
    }
    // Populate master_url for display:
    if probe.role == "master" && !probe.cluster_token.is_empty() {
        let store = state.store.lock().map_err(|e| e.to_string())?;
        if let Ok(host) = store.get_host(&host_id) {
            let port = host_actions::console_remote_port(probe.port);
            if !host.hostname.is_empty() {
                probe.master_url = format!(
                    "http://{}:{}/token?{}",
                    host.hostname, port, probe.cluster_token
                );
            }
        }
    } else if probe.role == "worker" && !probe.master.is_empty() && !probe.cluster_token.is_empty()
    {
        probe.master_url = format!("{}/token?{}", probe.master, probe.cluster_token);
    }
    Ok(probe)
}

async fn run_cangling_update(
    app: LegacyEventSink,
    state: State<'_, AppState>,
    host_id: String,
    port: Option<u16>,
) -> Result<host_actions::UpdateApplyResult, String> {
    run_cangling_update_core(std::sync::Arc::new(app), &state, host_id, port).await
}

async fn run_cangling_update_core(
    app: std::sync::Arc<dyn EventSink>,
    state: &AppState,
    host_id: String,
    port: Option<u16>,
) -> Result<host_actions::UpdateApplyResult, String> {
    let probe = run_probe(state, &host_id).await?;
    if !probe.supported {
        return Err(format!("unsupported CPU arch: {}", probe.arch));
    }
    let action = if probe.installed { "update" } else { "install" };
    let install_port = match port {
        Some(0) => return Err("安装端口必须在 1 到 65535 之间".into()),
        Some(port) => port,
        None => {
            let store = state.store.lock().map_err(|error| error.to_string())?;
            store.get_host(&host_id)?.update_port_or_default()
        }
    };
    let local_package = repo::local_cangling_update_package(&state.data_dir, &probe.arch)?;
    if probe.installed {
        if let Some(package) = local_package.as_ref() {
            if package.version.is_empty() || probe.version.trim().is_empty() {
                return Err("本地软件仓库包缺少可比较的版本信息，已拒绝替换现有程序".into());
            }
            if !host_actions::is_newer(&package.version, &probe.version) {
                return Err(format!(
                    "本地软件仓库版本 {} 不高于主机当前版本 {}，已取消更新",
                    package.version, probe.version
                ));
            }
        }
    }
    let (proxy, staged_package) = if let Some(package) = local_package {
        let data_dir = state.data_dir.clone();
        let (host, auth) = {
            let store = state.store.lock().map_err(|error| error.to_string())?;
            let host = store.get_host(&host_id)?;
            let auth = resolve_auth(&store, &host.auth, &data_dir)?;
            (host, auth)
        };
        let progress_app = app.clone();
        let progress_host_id = host_id.clone();
        let package_size = package.size;
        let mut last_emit = std::time::Instant::now() - std::time::Duration::from_secs(1);
        let staged = host_sync::upload_cangling_update_package(
            &host,
            &auth,
            &probe.arch,
            &package.path,
            package.size,
            &package.sha256,
            move |done| {
                let now = std::time::Instant::now();
                if done < package_size
                    && now.duration_since(last_emit) < std::time::Duration::from_millis(200)
                {
                    return;
                }
                last_emit = now;
                let pct = if package_size == 0 {
                    0
                } else {
                    ((done.saturating_mul(80) / package_size).min(80)) as u8
                };
                emit_event(
                    progress_app.as_ref(),
                    "cangling-update-progress",
                    &UpdateApplyProgress {
                        host_id: progress_host_id.clone(),
                        phase: "upload".into(),
                        message: "正在从本地软件仓库上传".into(),
                        pct,
                    },
                );
            },
        )
        .await?;
        (String::new(), staged)
    } else {
        let remote_port = require_injected(state, &host_id)?;
        (host_actions::inject_proxy_url(remote_port), String::new())
    };
    let cmd = host_actions::wrap_apply_command(
        action,
        &probe.arch,
        &proxy,
        install_port,
        &staged_package,
    );
    emit_event(
        app.as_ref(),
        "cangling-update-progress",
        &UpdateApplyProgress {
            host_id: host_id.clone(),
            phase: "download".into(),
            message: if action == "install" {
                if staged_package.is_empty() {
                    "正在下载并安装…".into()
                } else {
                    "正在使用本地软件仓库安装…".into()
                }
            } else if staged_package.is_empty() {
                "正在下载更新…".into()
            } else {
                "正在使用本地软件仓库更新…".into()
            },
            pct: 0,
        },
    );
    let out = ssh_run_apply_progress(app.clone(), state, &host_id, cmd).await?;
    if out.exit_status != 0 {
        let err = format!(
            "{action} failed (exit {}): {}\n{}",
            out.exit_status,
            out.stderr.trim(),
            out.stdout.trim()
        );
        emit_event(
            app.as_ref(),
            "cangling-update-progress",
            &UpdateApplyProgress {
                host_id: host_id.clone(),
                phase: "error".into(),
                message: "更新失败".into(),
                pct: 0,
            },
        );
        return Err(err);
    }
    emit_event(
        app.as_ref(),
        "cangling-update-progress",
        &UpdateApplyProgress {
            host_id,
            phase: "done".into(),
            message: if action == "install" {
                "安装完成".into()
            } else {
                "更新完成".into()
            },
            pct: 100,
        },
    );
    Ok(host_actions::UpdateApplyResult {
        action: action.to_string(),
        stdout: out.stdout,
        stderr: out.stderr,
        exit_status: out.exit_status,
    })
}

async fn set_cangling_role(
    state: State<'_, AppState>,
    host_id: String,
    role: String,
    token: Option<String>,
    master: Option<String>,
    port: Option<u16>,
) -> Result<host_actions::SetRoleResult, String> {
    set_cangling_role_core(&state, &host_id, &role, token, master, port).await
}

async fn set_cangling_role_core(
    state: &AppState,
    host_id: &str,
    role: &str,
    token: Option<String>,
    master: Option<String>,
    port: Option<u16>,
) -> Result<host_actions::SetRoleResult, String> {
    let role = host_actions::normalize_role(&role)?;
    let token = token.unwrap_or_default();
    let master = master.unwrap_or_default();
    let selected_port = if role == "master" {
        match port {
            Some(0) => return Err("端口必须在 1 到 65535 之间".into()),
            Some(port) => port,
            None => host_actions::DEFAULT_CONSOLE_PORT,
        }
    } else {
        0
    };
    let cmd = host_actions::wrap_set_role_command(role, token.trim(), master.trim(), selected_port);
    let out = ssh_run(state, host_id, cmd).await?;
    if out.exit_status != 0 {
        return Err(format!(
            "切换运行模式失败 (exit {}): {}\n{}",
            out.exit_status,
            out.stderr.trim(),
            out.stdout.trim()
        ));
    }
    let (parsed_role, active, token_set, parsed_master) =
        host_actions::parse_set_role(&out.stdout)?;
    let host_for_sync = {
        let store = state.store.lock().map_err(|e| e.to_string())?;
        let mut host = store.get_host(&host_id)?;
        host.update_role = parsed_role.clone();
        if parsed_role == "master" {
            host.update_port = selected_port;
        }
        store.update_host(&host)?;
        host
    };
    // Persist the changed runtime role to the remote host catalogue as well.
    // A missing login/temporary server error must not undo a successful role
    // change on the host itself; the normal sync will retry it later.
    if host_for_sync.owned {
        if let Err(err) = push_host_to_server(state, &host_for_sync).await {
            eprintln!("同步主机类型到服务器失败（{}）: {err}", host_for_sync.name);
        }
    }
    // Build master_url for display:
    // - master role: host's own URL + token
    // - worker role: master URL + token
    let master_url = if parsed_role == "master" {
        let store = state.store.lock().map_err(|e| e.to_string())?;
        if let Ok(host) = store.get_host(&host_id) {
            if !host.hostname.is_empty() && !token.is_empty() {
                format!("http://{}:{}/token?{}", host.hostname, selected_port, token)
            } else {
                String::new()
            }
        } else {
            String::new()
        }
    } else if parsed_role == "worker" && !parsed_master.is_empty() {
        let token = token.trim();
        if !token.is_empty() {
            format!("{}/token?{}", parsed_master, token)
        } else {
            String::new()
        }
    } else {
        String::new()
    };
    Ok(host_actions::SetRoleResult {
        role: parsed_role,
        active,
        token_set,
        master: parsed_master,
        master_url,
        stdout: out.stdout,
        stderr: out.stderr,
        exit_status: out.exit_status,
    })
}

fn uninject_proxy(state: State<'_, AppState>, host_id: String) -> Result<(), String> {
    let mut injected = state.injected_proxies.lock().map_err(|e| e.to_string())?;
    if injected
        .get(&host_id)
        .is_some_and(|handle| handle.stop_tx.is_none())
    {
        return Err("该代理由外部连接注入，无法在此处关闭".into());
    }
    match injected.remove(&host_id) {
        Some(handle) => {
            if let Some(stop_tx) = handle.stop_tx {
                let _ = stop_tx.send(());
            }
            Ok(())
        }
        None => Err("该主机未注入代理".into()),
    }
}

// ---- cangling-update console (host + probed service port, no SSH forward) ---

#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct ClusterConsole {
    url: String,
    port: u16,
}

async fn cluster_console_url(
    state: State<'_, AppState>,
    host_id: String,
) -> Result<ClusterConsole, String> {
    cluster_console_url_core(&state, &host_id).await
}

async fn cluster_console_url_core(
    state: &AppState,
    host_id: &str,
) -> Result<ClusterConsole, String> {
    let probe = run_probe(state, host_id).await?;
    if !probe.installed {
        return Err("该主机尚未安装 cangling-update，请先安装更新程序".into());
    }
    let host = {
        let store = state.store.lock().map_err(|e| e.to_string())?;
        store.get_host(&host_id)?
    };
    let port = host_actions::console_remote_port(probe.port);
    let mut url = host_actions::console_url(&host.hostname, port);
    let cmd = host_actions::wrap_issue_session_command(&probe.binary);
    if let Ok(out) = ssh_run(state, host_id, cmd).await {
        if let Ok(session) = host_actions::parse_console_session(&out.stdout) {
            url = host_actions::console_url_with_token(&host.hostname, port, &session.token);
        }
    }
    Ok(ClusterConsole { url, port })
}

// ---- login, host & tunnel sync --------------------------------------------

#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct LoginStatus {
    avatar: String,
    logged_in: bool,
    server_url: String,
    user_id: i64,
    username: String,
    nickname: String,
}

fn read_login_status(store: &Store) -> LoginStatus {
    LoginStatus {
        avatar: store.get_setting(sync::SETTING_AVATAR).ok().flatten().unwrap_or_default(),
        logged_in: store
            .get_setting(sync::SETTING_TOKEN)
            .ok()
            .flatten()
            .map(|t| !t.is_empty())
            .unwrap_or(false),
        server_url: store
            .get_setting(sync::SETTING_SERVER_URL)
            .ok()
            .flatten()
            .filter(|url| !url.trim().is_empty())
            .unwrap_or_else(|| sync::DEFAULT_SERVER_URL.to_owned()),
        user_id: store
            .get_setting(sync::SETTING_USER_ID)
            .ok()
            .flatten()
            .and_then(|value| value.parse().ok())
            .unwrap_or_default(),
        username: store
            .get_setting(sync::SETTING_USERNAME)
            .ok()
            .flatten()
            .unwrap_or_default(),
        nickname: store
            .get_setting(sync::SETTING_NICKNAME)
            .ok()
            .flatten()
            .unwrap_or_default(),
    }
}

async fn refresh_login_profile(state: &AppState) {
    let credentials={
        let Ok(store)=state.store.lock() else{return};
        let Some(credentials)=login_credentials(&store) else{return};
        let now=chrono::Utc::now().timestamp_millis();
        let checked=store.get_setting(sync::SETTING_AVATAR_CHECKED).ok().flatten().and_then(|v|v.parse::<i64>().ok()).unwrap_or(0);
        if (0..60000).contains(&(now-checked)){return;}
        let _=store.set_setting(sync::SETTING_AVATAR_CHECKED,&now.to_string());credentials
    };
    if let Ok(profile)=sync::current_profile(&credentials.0,&credentials.1).await {
        if let Ok(store)=state.store.lock(){if login_credentials(&store).as_ref()==Some(&credentials){let _=store.set_setting(sync::SETTING_AVATAR,profile["avatar"].as_str().unwrap_or(""));let _=store.set_setting(sync::SETTING_NICKNAME,profile["nickname"].as_str().unwrap_or(""));}}
    }
}

fn login_credentials(store: &Store) -> Option<(String, String)> {
    let url = store.get_setting(sync::SETTING_SERVER_URL).ok().flatten()?;
    let token = store.get_setting(sync::SETTING_TOKEN).ok().flatten()?;
    if url.trim().is_empty() || token.trim().is_empty() {
        None
    } else {
        Some((url, token))
    }
}

/// Pull server hosts and tunnels and reconcile them with the local store.
async fn pull_sync(state: &AppState, url: &str, token: &str) -> Result<(), String> {
    let server_hosts = sync::pull_hosts(url, token).await?;
    let server_tunnels = sync::pull_tunnels(url, token).await?;
    let keys_dir = state.data_dir.join("keys");
    let server_by_id: HashMap<String, sync::SyncHost> = server_hosts
        .into_iter()
        .filter(|h| !h.id.is_empty())
        .map(|h| (h.id.clone(), h))
        .collect();

    {
        let store = state.store.lock().map_err(|e| e.to_string())?;
        let store = &*store;
        let local_hosts = store.list_hosts()?;

        for local in &local_hosts {
            if local.remote_id.is_empty() {
                continue;
            }
            if let Some(remote) = server_by_id.get(&local.remote_id) {
                match sync::sync_to_host(store, &keys_dir, remote) {
                    Ok(mut updated) => {
                        updated.id = local.id.clone();
                        if let Err(e) = store.update_host(&updated) {
                            eprintln!("更新主机 {} 失败: {e}", local.name);
                        }
                    }
                    Err(e) => eprintln!("同步主机 {} 失败: {e}", local.name),
                }
            } else {
                let _ = store.delete_host(&local.id);
            }
        }

        // Insert server hosts that are not present locally.
        let existing: HashSet<String> = store
            .list_hosts()?
            .into_iter()
            .filter_map(|h| {
                if h.remote_id.is_empty() {
                    None
                } else {
                    Some(h.remote_id)
                }
            })
            .collect();
        for (rid, remote) in &server_by_id {
            if !existing.contains(rid) {
                match sync::sync_to_host(store, &keys_dir, remote) {
                    Ok(host) => {
                        if let Err(e) = store.add_host(&host) {
                            eprintln!("导入主机 {rid} 失败: {e}");
                        }
                    }
                    Err(e) => eprintln!("导入主机 {rid} 失败: {e}"),
                }
            }
        }
    }

    let tunnel_by_id: HashMap<String, sync::SyncTunnel> = server_tunnels
        .into_iter()
        .filter(|t| !t.id.is_empty())
        .map(|t| (t.id.clone(), t))
        .collect();
    {
        let store = state.store.lock().map_err(|e| e.to_string())?;
        let local_tunnels = store.list_tunnels()?;
        for local in &local_tunnels {
            if store.get_setting(&tunnel_dirty_key(&local.id))?.as_deref() == Some("1") {
                continue; // Local edits require explicit upload before a pull may replace them.
            }
            // The server currently stores only SSH tunnels. A locally converted
            // WSS tunnel can retain its old remote_id; never restore its old SSH
            // listener address (which may not belong to this computer).
            if local.tunnel_type == "websocket" {
                continue;
            }
            if local.remote_id.is_empty() {
                continue;
            }
            if let Some(remote) = tunnel_by_id.get(&local.remote_id) {
                match sync::sync_to_tunnel(&store, &keys_dir, remote) {
                    Ok(mut updated) => {
                        updated.id = local.id.clone();
                        if let Err(e) = store.update_tunnel(&updated) {
                            eprintln!("更新隧道 {} 失败: {e}", local.name);
                        }
                    }
                    Err(e) => eprintln!("同步隧道 {} 失败: {e}", local.name),
                }
            } else {
                let _ = store.delete_tunnel(&local.id);
            }
        }
        let existing: HashSet<String> = store
            .list_tunnels()?
            .into_iter()
            .filter_map(|t| (!t.remote_id.is_empty()).then_some(t.remote_id))
            .collect();
        for (remote_id, remote) in &tunnel_by_id {
            if !existing.contains(remote_id) {
                match sync::sync_to_tunnel(&store, &keys_dir, remote) {
                    Ok(tunnel) => {
                        if let Err(e) = store.add_tunnel(&tunnel) {
                            eprintln!("导入隧道 {remote_id} 失败: {e}");
                        }
                    }
                    Err(e) => eprintln!("导入隧道 {remote_id} 失败: {e}"),
                }
            }
        }
    }

    Ok(())
}

/// Full sync: pull + reconcile, then push local-only hosts and tunnels.
async fn sync_now(state: &AppState) -> Result<(), String> {
    let (url, token) = {
        let store = state.store.lock().map_err(|e| e.to_string())?;
        login_credentials(&store).ok_or("未登录")?
    };

    pull_sync(state, &url, &token).await?;
    let certificate_result = certificate_sync::synchronize(state).await;

    // Push local-only hosts. Keep trying the remaining hosts after one fails,
    // but report every failure so the UI never claims that an incomplete sync
    // succeeded (public-host permission errors are especially important).
    let to_push: Vec<Host> = {
        let store = state.store.lock().map_err(|e| e.to_string())?;
        store
            .list_hosts()?
            .into_iter()
            .filter(|h| h.remote_id.is_empty())
            .collect()
    };
    let mut push_errors = Vec::new();
    if let Err(error) = certificate_result {
        push_errors.push(format!("证书同步：{error}"));
    }
    for local in to_push {
        let sync_host = {
            let store = state.store.lock().map_err(|e| e.to_string())?;
            sync::host_to_sync(&store, &state.data_dir, &local)?
        };
        match sync::push_host(&url, &token, &sync_host).await {
            Ok(remote) if !remote.id.is_empty() => {
                let store = state.store.lock().map_err(|e| e.to_string())?;
                let mut updated = local.clone();
                updated.remote_id = remote.id;
                store.update_host(&updated)?;
            }
            Ok(_) => push_errors.push(format!("{}: 服务器未返回主机ID", local.name)),
            Err(e) => push_errors.push(format!("{}: {e}", local.name)),
        }
    }

    let tunnels_to_push: Vec<Tunnel> = {
        let store = state.store.lock().map_err(|e| e.to_string())?;
        store
            .list_tunnels()?
            .into_iter()
            .filter(|t| t.remote_id.is_empty() && t.tunnel_type == "ssh")
            .collect()
    };
    for local in tunnels_to_push {
        let sync_tunnel = {
            let store = state.store.lock().map_err(|e| e.to_string())?;
            sync::tunnel_to_sync(&store, &state.data_dir, &local)?
        };
        match sync::push_tunnel(&url, &token, &sync_tunnel).await {
            Ok(remote) if !remote.id.is_empty() => {
                let store = state.store.lock().map_err(|e| e.to_string())?;
                let mut updated = local.clone();
                updated.remote_id = remote.id;
                updated.user_id = remote.user_id;
                store.update_tunnel(&updated)?;
            }
            Ok(_) => push_errors.push(format!("{}: 服务器未返回隧道ID", local.name)),
            Err(e) => push_errors.push(format!("{}: {e}", local.name)),
        }
    }

    if push_errors.is_empty() {
        Ok(())
    } else {
        Err(format!("部分本地数据上传失败：{}", push_errors.join("；")))
    }
}

async fn push_host_to_server(state: &AppState, host: &Host) -> Result<String, String> {
    let (url, token) = {
        let store = state.store.lock().map_err(|e| e.to_string())?;
        login_credentials(&store).ok_or("未登录")?
    };
    let sync_host = {
        let store = state.store.lock().map_err(|e| e.to_string())?;
        sync::host_to_sync(&store, &state.data_dir, host)?
    };
    let remote = sync::push_host(&url, &token, &sync_host).await?;
    if remote.id.is_empty() {
        return Err("服务器未返回主机ID".into());
    }
    {
        let store = state.store.lock().map_err(|e| e.to_string())?;
        let mut updated = host.clone();
        updated.remote_id = remote.id.clone();
        store.update_host(&updated)?;
    }
    Ok(remote.id)
}

async fn delete_remote_host(state: &AppState, remote_id: &str) -> Result<(), String> {
    let (url, token) = {
        let store = state.store.lock().map_err(|e| e.to_string())?;
        login_credentials(&store).ok_or("未登录")?
    };
    sync::delete_remote(&url, &token, remote_id).await
}

fn tunnel_dirty_key(id: &str) -> String {
    format!("tunnel_pending_upload:{id}")
}

fn tunnel_config_matches(a: &sync::SyncTunnel, b: &sync::SyncTunnel) -> bool {
    let kind = |s: &str| {
        if s.is_empty() {
            "ssh".to_owned()
        } else {
            s.to_owned()
        }
    };
    a.name == b.name
        && kind(&a.tunnel_type) == kind(&b.tunnel_type)
        && a.websocket_url == b.websocket_url
        && a.direction == b.direction
        && a.local_host == b.local_host
        && a.local_port == b.local_port
        && a.remote_host == b.remote_host
        && a.remote_port == b.remote_port
        && a.ssh_host == b.ssh_host
        && a.ssh_port == b.ssh_port
        && a.username == b.username
        && a.auth_method == b.auth_method
}

async fn upload_tunnel_to_server(state: &AppState, id: &str) -> Result<(), String> {
    let (url, token, mut snapshot, payload) = {
        let store = state.store.lock().map_err(|e| e.to_string())?;
        let (url, token) = login_credentials(&store).ok_or("请先登录维护中心")?;
        let tunnel = store.get_tunnel(id)?;
        tunnel.validate()?;
        let payload = sync::tunnel_to_sync(&store, &state.data_dir, &tunnel)?;
        store.set_setting(&tunnel_dirty_key(id), "1")?;
        (url, token, tunnel, payload)
    };
    let remote = sync::push_tunnel(&url, &token, &payload).await?;
    if remote.id.is_empty() {
        return Err("服务器未返回隧道 ID，本地配置仍已保留".into());
    }
    // Preserve edits made while the network request was in flight. Only update
    // relationship IDs here; never write the stale snapshot over current data.
    {
        let store = state.store.lock().map_err(|e| e.to_string())?;
        let mut current = store.get_tunnel(id)?;
        current.remote_id = remote.id.clone();
        current.user_id = remote.user_id;
        store.update_tunnel(&current)?;
    }
    let persisted = sync::pull_tunnels(&url, &token)
        .await?
        .into_iter()
        .find(|t| t.id == remote.id)
        .ok_or("服务器未返回刚保存的隧道，本地修改仍受保护，请稍后重试上传")?;
    if !tunnel_config_matches(&payload, &persisted) {
        return Err("服务器没有完整保存隧道配置（可能尚不支持 WebSocket 字段），请更新维护中心后重试。本地配置已保留，普通同步不会覆盖。".into());
    }
    snapshot.remote_id = remote.id;
    snapshot.user_id = remote.user_id;
    let store = state.store.lock().map_err(|e| e.to_string())?;
    let current = store.get_tunnel(id)?;
    if serde_json::to_value(&current).map_err(|e| e.to_string())?
        != serde_json::to_value(&snapshot).map_err(|e| e.to_string())?
    {
        return Err("上传期间本地配置再次修改；已保留新修改，请再次点击上传同步".into());
    }
    store.delete_setting(&tunnel_dirty_key(id))?;
    Ok(())
}

async fn push_tunnel_to_server(state: &AppState, tunnel: &Tunnel) -> Result<(String, i64), String> {
    let (url, token) = {
        let store = state.store.lock().map_err(|e| e.to_string())?;
        login_credentials(&store).ok_or("未登录")?
    };
    let sync_tunnel = {
        let store = state.store.lock().map_err(|e| e.to_string())?;
        sync::tunnel_to_sync(&store, &state.data_dir, tunnel)?
    };
    let remote = sync::push_tunnel(&url, &token, &sync_tunnel).await?;
    if remote.id.is_empty() {
        return Err("服务器未返回隧道ID".into());
    }
    {
        let store = state.store.lock().map_err(|e| e.to_string())?;
        let mut updated = tunnel.clone();
        updated.remote_id = remote.id.clone();
        updated.user_id = remote.user_id;
        store.update_tunnel(&updated)?;
    }
    Ok((remote.id, remote.user_id))
}

async fn delete_remote_tunnel(state: &AppState, remote_id: &str) -> Result<(), String> {
    let (url, token) = {
        let store = state.store.lock().map_err(|e| e.to_string())?;
        login_credentials(&store).ok_or("未登录")?
    };
    sync::delete_remote_tunnel(&url, &token, remote_id).await
}

async fn login(
    state: State<'_, AppState>,
    server_url: String,
    username: String,
    password: String,
) -> Result<LoginStatus, String> {
    let url = server_url.trim().to_string();
    if url.is_empty() {
        return Err("服务器地址不能为空".into());
    }
    let data = sync::login(&url, username.trim(), &password).await?;
    {
        let store = state.store.lock().map_err(|e| e.to_string())?;
        crate::agent_account::stop_tasks(&state,&store)?;
        store.set_setting(sync::SETTING_SERVER_URL, &url)?;
        store.set_setting(sync::SETTING_TOKEN, &data.token)?;
        store.set_setting(sync::SETTING_USERNAME, &data.user_name)?;
        store.set_setting(sync::SETTING_NICKNAME, &data.nick_name)?;
        store.delete_setting(sync::SETTING_AVATAR)?;store.delete_setting(sync::SETTING_AVATAR_CHECKED)?;
        store.set_setting(sync::SETTING_USER_ID, &data.user_id.to_string())?;
    }
    // Initial sync is best-effort: a login should still succeed if it fails.
    if let Err(e) = sync_now(&state).await {
        eprintln!("登录后首次同步失败: {e}");
    }
    let store = state.store.lock().map_err(|e| e.to_string())?;
    Ok(read_login_status(&store))
}

async fn logout(state: State<'_, AppState>) -> Result<LoginStatus, String> {
    let store = state.store.lock().map_err(|e| e.to_string())?;
    crate::agent_account::stop_tasks(&state,&store)?;
    store.delete_setting(sync::SETTING_TOKEN)?;
    store.delete_setting(sync::SETTING_USERNAME)?;
    store.delete_setting(sync::SETTING_NICKNAME)?;
    store.delete_setting(sync::SETTING_AVATAR)?;store.delete_setting(sync::SETTING_AVATAR_CHECKED)?;
    store.delete_setting(sync::SETTING_USER_ID)?;
    Ok(read_login_status(&store))
}

async fn get_login_status(state: State<'_, AppState>) -> Result<LoginStatus, String> {
    refresh_login_profile(&state).await;
    let store = state.store.lock().map_err(|e| e.to_string())?;
    Ok(read_login_status(&store))
}

async fn sync_hosts(state: State<'_, AppState>) -> Result<(), String> {
    sync_now(&state).await
}

async fn sync_public_hosts(state: State<'_, AppState>) -> Result<(), String> {
    // Startup synchronization must be bidirectional too. A host may have been
    // created while logged out, or its first best-effort upload may have failed;
    // pull-only synchronization would otherwise leave it local forever.
    sync_now(&state).await
}

/// Record fatal startup errors in the initialized application log.
pub fn log_error(message: &str) {
    logging::error(message);
}

#[cfg(test)]
mod tunnel_sync_regression {
    use super::*;
    use axum::{Json, Router, routing::get};
    use serde_json::json;

    #[tokio::test]
    async fn account_sync_does_not_replace_local_wss_with_old_ssh_settings() {
        let app = Router::new()
            .route("/api/v1/keeper/host/list", get(|| async { Json(json!({"code":200,"success":true,"data":{"hosts":[]}})) }))
            .route("/api/v1/keeper/tunnel/list", get(|| async { Json(json!({"code":200,"success":true,"data":{"tunnels":[{
                "id":"old-ssh-id","name":"hn-master","direction":"local","localHost":"10.141.8.61","localPort":22,
                "remoteHost":"192.168.3.215","remotePort":12345,"sshHost":"192.168.3.215","sshPort":22,"username":"root","authMethod":"password"
            }]}})) }));
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let server = tokio::spawn(async move {
            axum::serve(listener, app).await.unwrap();
        });
        let directory = std::env::temp_dir().join(format!("keeper-wss-sync-{}", Uuid::new_v4()));
        let state = create_app_state(directory.clone()).unwrap();
        let mut local =
            tunnel::parse_ssh_command("ssh -L 12345:localhost:22 root@example.test").unwrap();
        local.id = "local-wss-id".into();
        local.name = "hn-master".into();
        local.remote_id = "old-ssh-id".into();
        local.tunnel_type = "websocket".into();
        local.websocket_url = "wss://example.test:7443/update/api/tunnel/ws".into();
        state.store.lock().unwrap().add_tunnel(&local).unwrap();
        pull_sync(&state, &format!("http://{address}"), "test-token")
            .await
            .unwrap();
        let store = state.store.lock().unwrap();
        let saved = store.get_tunnel(&local.id).unwrap();
        assert_eq!(saved.tunnel_type, "websocket");
        assert_eq!(saved.websocket_url, local.websocket_url);
        assert_eq!(saved.local_host, "127.0.0.1");
        assert_eq!(saved.local_port, 12345);
        assert_eq!(store.list_tunnels().unwrap().len(), 1);
        drop(store);
        drop(state);
        server.abort();
        std::fs::remove_dir_all(directory).unwrap();
    }
}

#[cfg(test)]
mod tunnel_sync_tests;

mod agent_test_reuse;
