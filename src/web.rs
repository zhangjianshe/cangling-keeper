//! Browser-based frontend for cangling-keeper.
//!
//! The API exposes a compact `invoke(command, args)` transport so the frontend
//! can share one JSON endpoint while live events use WebSocket.

use std::net::SocketAddr;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};

use axum::body::Body;
use axum::extract::ws::{Message, WebSocket, WebSocketUpgrade};
use axum::extract::{ConnectInfo, DefaultBodyLimit, Path as AxumPath, State};
use axum::http::{HeaderMap, StatusCode, Uri, header};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
static MANAGED_SOCKETS:std::sync::atomic::AtomicBool=std::sync::atomic::AtomicBool::new(false);
use axum::serve::ListenerExt;
use futures_util::StreamExt;
use rust_embed::Embed;
use serde::Serialize;
use serde::de::DeserializeOwned;
use serde_json::{Value, json};
use tokio::sync::{broadcast, oneshot};
use uuid::Uuid;

use crate::host::Host;
use crate::proxy::{self, ProxySettings};
use crate::ssh::{self, ResolvedAuth, TerminalMsg};
use crate::tunnel::{Tunnel, TunnelInfo};
use crate::{
    AppState, InjectedHandle, TerminalHandle, apply_probe, create_app_state, create_certificate,
    current_proxy_status, delete_remote_host, delete_remote_tunnel, import_certificate,
    local_hostname, persist_proxy, push_host_to_server, push_tunnel_to_server, read_login_status,
    resolve_auth, resolve_key_path, stop_local_locked, sync, sync_now,
};

#[derive(Embed)]
#[folder = "ui/"]
struct UiAssets;

#[derive(Clone)]
pub(crate) struct WebState {
    core: Arc<AppState>,
    events: broadcast::Sender<WebEvent>,
    shutdown: Arc<Mutex<Option<oneshot::Sender<()>>>>,
}

impl crate::EventSink for WebState {
    fn emit_json(&self, event: &str, payload: Value) {
        let _ = self.events.send(WebEvent {
            event: event.into(),
            payload,
        });
    }
}

#[derive(Clone, Debug, Serialize)]
struct WebEvent {
    event: String,
    payload: Value,
}

impl WebState {
    fn emit<T: Serialize>(&self, event: &str, payload: T) {
        if let Ok(payload) = serde_json::to_value(payload) {
            let _ = self.events.send(WebEvent {
                event: event.into(),
                payload,
            });
        }
    }
}

pub(crate) fn run_from_args(listeners:crate::socket_activation::Listeners) -> Result<(), String> {
    let listen = listen_from_args()?;
    let mut data_dir = default_data_dir()?;
    let mut open = true;
    let mut https_address = listeners.https.as_ref().map(|listener| listener.local_addr()).transpose().map_err(|e|e.to_string())?;
    let args: Vec<String> = std::env::args().collect();
    let mut index = 1;
    while index < args.len() {
        match args[index].as_str() {
            "--listen" => index += 1,
            "--data-dir" => {
                index += 1;
                data_dir = PathBuf::from(args.get(index).ok_or("--data-dir 缺少目录")?);
            }
            "--no-open" => open = false,
            "--no-https" => https_address = None,
            "--https-listen" => {index += 1;https_address = Some(args.get(index).ok_or("--https-listen 缺少地址")?.parse().map_err(|_|"无效 HTTPS 监听地址")?);},
            _ => {}
        }
        index += 1;
    }
    crate::logging::init(&data_dir)?;
    let address: SocketAddr = listen
        .parse()
        .map_err(|error| format!("无效监听地址 {listen}：{error}"))?;
    let runtime = tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .build()
        .map_err(|error| error.to_string())?;
    if https_address.is_some_and(|v|!v.ip().is_loopback()){return Err("HTTPS 仅允许监听本机回环地址".into());}
    listeners.validate(address,https_address)?;
    runtime.block_on(run(address, data_dir, open, https_address,listeners))
}

pub(crate) fn home_url_from_args() -> Result<String, String> {
    let mut address: SocketAddr = listen_from_args()?
        .parse()
        .map_err(|error| format!("无效监听地址：{error}"))?;
    if address.ip().is_unspecified() {
        address.set_ip(std::net::IpAddr::V4(std::net::Ipv4Addr::LOCALHOST));
    }
    Ok(format!("http://{address}"))
}

fn listen_from_args() -> Result<String, String> {
    let args: Vec<String> = std::env::args().collect();
    let mut listen = "127.0.0.1:7801".to_string();
    let mut index = 1;
    while index < args.len() {
        if args[index] == "--listen" {
            index += 1;
            listen = args.get(index).ok_or("--listen 缺少地址")?.clone();
        }
        index += 1;
    }
    Ok(listen)
}

fn default_data_dir() -> Result<PathBuf, String> {
    crate::platform_dirs::data_dir()
        .map(|dir| dir.join("cn.cangling.keeper"))
        .ok_or_else(|| "无法确定用户数据目录，请使用 --data-dir 指定".into())
}

async fn termination_signal(){
    #[cfg(unix)]{if let Ok(mut signal)=tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate()){signal.recv().await;}else{std::future::pending::<()>().await;}}
    #[cfg(not(unix))]std::future::pending::<()>().await;
}

async fn run(address: SocketAddr, data_dir: PathBuf, open: bool, https_address: Option<SocketAddr>,mut inherited:crate::socket_activation::Listeners) -> Result<(), String> {
    proxy::ensure_loopback_not_proxied();
    let core = Arc::new(create_app_state(data_dir).map_err(|error| error.to_string())?);
    let (events, _) = broadcast::channel(512);
    let (shutdown_tx, shutdown_rx) = oneshot::channel();
    let state = WebState {
        core,
        events,
        shutdown: Arc::new(Mutex::new(Some(shutdown_tx))),
    };
    let app = Router::new()
        .route("/api/health", get(|| async { Json(json!({ "ok": true, "version": env!("CARGO_PKG_VERSION"), "pid": std::process::id() })) }))
        .route("/api/events", get(events_socket))
        .route("/api/earth/events", get(earth_events))
        .route("/api/earth/segment",post(earth_segment).layer(DefaultBodyLimit::max(9*1024*1024)))
        .route("/api/earth/segmentation/{id}/{kind}",get(earth_segmentation_asset))
        .route("/api/earth/images/{id}",get(earth_image))
        .route("/api/cis/public-data/exports/{session}/{id}",get(cis_public_data_export))
        .route("/api/earth/models/{id}",get(earth_model))
        .route("/api/history/restore",post(restore_history).layer(DefaultBodyLimit::max(32*1024*1024)))
        .route("/api/projects/upload",post(upload_project_file).layer(DefaultBodyLimit::max(64*1024*1024)))
        .route("/api/attachments/upload",post(upload_attachment).layer(DefaultBodyLimit::max(6*1024*1024)))
        .route("/api/invoke/{command}", post(invoke))
        .fallback(static_asset)
        .with_state(state.clone());
    let activated=inherited.http.is_some();
    MANAGED_SOCKETS.store(activated,std::sync::atomic::Ordering::Relaxed);
    let listener = if let Some(listener)=inherited.http.take(){tokio::net::TcpListener::from_std(listener).map_err(|e|e.to_string())?}else{tokio::net::TcpListener::bind(address).await.map_err(|error| format!("监听 {address} 失败：{error}"))?};
    let actual = listener.local_addr().map_err(|error| error.to_string())?;
    let url = format!("http://{actual}");
    crate::logging::info(&format!("cangling-keeper Web 服务已启动：{url}"));
    println!("按 Ctrl+C 停止服务");
    if open {
        let url = url.clone();
        std::thread::spawn(move || {
            std::thread::sleep(std::time::Duration::from_millis(300));
            let _ = crate::open_with_command(&url);
        });
    }
    let (stop_tx, stop_rx) = tokio::sync::watch::channel(false);
    let tls_task = if let Some(address) = https_address {
        match crate::local_https::Listener::bind(address,inherited.https.take()).await {
            Ok(tls) => {
                crate::logging::info(&format!("Keeper HTTPS 已启动：https://{address}（local.cangling.cn）"));
                let router=app.clone();let mut stop=stop_rx.clone();
                Some(tokio::spawn(async move {axum::serve(tls.tap_io(|_|{}),router.into_make_service_with_connect_info::<SocketAddr>()).with_graceful_shutdown(async move {let _=stop.changed().await;}).await}))
            }
            Err(e) => {crate::logging::error(&e);None}
        }
    } else {None};
    let shutdown = tokio::spawn(async move {
        tokio::select! {_=tokio::signal::ctrl_c()=>{},_=shutdown_rx=>{},_=termination_signal()=>{}}
        let _=stop_tx.send(true);
        let _=state.core.mcp_pool.clear();crate::agent_actions::shutdown();
        state.emit("server-shutdown",json!({}));crate::sync_process::shutdown();
    });
    let mut http_stop=stop_rx.clone();
    let server = axum::serve(
        listener,
        app.into_make_service_with_connect_info::<SocketAddr>(),
    )
    .with_graceful_shutdown(async move {let _=http_stop.changed().await;});
    let mut stop=stop_rx;
    let result=tokio::select! {
        result=std::future::IntoFuture::into_future(server)=>result.map_err(|e|e.to_string()),
        _=async {let _=stop.changed().await;tokio::time::sleep(std::time::Duration::from_secs(3)).await;}=>Ok(()),
    };
    if let Some(task)=tls_task{task.abort();let _=task.await;}
    shutdown.abort();
    crate::agent_actions::shutdown();
    crate::sync_process::shutdown();
    result
}

async fn cis_public_data_export(ConnectInfo(peer):ConnectInfo<SocketAddr>,headers:HeaderMap,State(state):State<WebState>,AxumPath((session,id)):AxumPath<(String,String)>,axum::extract::Query(query):axum::extract::Query<crate::cis_mcp_exports::DownloadQuery>)->Response {
 if authorize_root_install(peer,&headers).is_err() || headers.get("sec-fetch-site").and_then(|v|v.to_str().ok()).is_some_and(|v|!matches!(v,"same-origin"|"none")){return StatusCode::FORBIDDEN.into_response();}
 let result=state.core.store.lock().map_err(|_|"存储不可用".to_string()).and_then(|store|crate::cis_mcp_exports::saved(&store,&session,&id,&query));
 match result{Ok(bytes)=>Response::builder().header(header::CONTENT_TYPE,"text/csv; charset=utf-8").header(header::CACHE_CONTROL,"no-store").header("X-Content-Type-Options","nosniff").header("Cross-Origin-Resource-Policy","same-origin").header(header::CONTENT_DISPOSITION,format!("attachment; filename=\"public-data-{id}.csv\"")).body(Body::from(bytes)).unwrap_or_else(|_|StatusCode::INTERNAL_SERVER_ERROR.into_response()),Err(_)=>StatusCode::NOT_FOUND.into_response()}
}

async fn earth_segment(ConnectInfo(peer):ConnectInfo<SocketAddr>,headers:HeaderMap,State(state):State<WebState>,Json(args):Json<Value>)->InvokeResponse {
 if authorize_root_install(peer,&headers).is_err() || headers.get("sec-fetch-site").and_then(|v|v.to_str().ok()).is_some_and(|v|!matches!(v,"same-origin"|"none")){return fail(StatusCode::FORBIDDEN,"分割仅允许本机同源请求");}
 match crate::agent_segmentation::segment(&state.core,&args).await{Ok(v)=>ok(v),Err(e)=>fail(StatusCode::BAD_REQUEST,e)}
}
async fn earth_segmentation_asset(ConnectInfo(peer):ConnectInfo<SocketAddr>,headers:HeaderMap,State(state):State<WebState>,AxumPath((id,kind)):AxumPath<(String,String)>)->Response {
 if authorize_root_install(peer,&headers).is_err() || headers.get("sec-fetch-site").and_then(|v|v.to_str().ok()).is_some_and(|v|!matches!(v,"same-origin"|"none")){return StatusCode::FORBIDDEN.into_response();}
 let result=state.core.store.lock().map_err(|_|"存储不可用".to_string()).and_then(|s|crate::agent_segmentation::asset(&s,&id,&kind));
 match result{Ok((mime,data))=>Response::builder().header(header::CONTENT_TYPE,mime).header(header::CACHE_CONTROL,"no-store").header("X-Content-Type-Options","nosniff").header("Cross-Origin-Resource-Policy","same-origin").body(Body::from(data)).unwrap_or_else(|_|StatusCode::INTERNAL_SERVER_ERROR.into_response()),Err(_)=>StatusCode::NOT_FOUND.into_response()}
}

async fn earth_image(ConnectInfo(peer):ConnectInfo<SocketAddr>,headers:HeaderMap,State(state):State<WebState>,AxumPath(id):AxumPath<String>,uri:Uri)->Response {
    if authorize_root_install(peer,&headers).is_err() || headers.get("sec-fetch-site").and_then(|v|v.to_str().ok()).is_some_and(|v|!matches!(v,"same-origin"|"none")) {return StatusCode::FORBIDDEN.into_response();}
    let result=state.core.store.lock().map_err(|_|"存储不可用".to_string()).and_then(|s|crate::agent_earth::image_data(&s,&id));
    match result {Ok((mime,bytes))=>{
        let extension=match mime.as_str(){"image/png"=>"png","image/jpeg"=>"jpg",_=>"webp"};
        let disposition=if uri.query()==Some("download=1"){format!("attachment; filename=\"image.{extension}\"")}else{"inline".into()};
        Response::builder().header(header::CONTENT_TYPE,mime).header(header::CACHE_CONTROL,"no-store").header("X-Content-Type-Options","nosniff").header("Cross-Origin-Resource-Policy","same-origin").header(header::CONTENT_DISPOSITION,disposition).body(Body::from(bytes)).unwrap_or_else(|_|StatusCode::INTERNAL_SERVER_ERROR.into_response())
    },Err(_)=>StatusCode::NOT_FOUND.into_response()}
}

async fn earth_model(ConnectInfo(peer):ConnectInfo<SocketAddr>,headers:HeaderMap,State(state):State<WebState>,AxumPath(id):AxumPath<String>,uri:Uri)->Response {
    if authorize_root_install(peer,&headers).is_err() || headers.get("sec-fetch-site").and_then(|v|v.to_str().ok()).is_some_and(|v|!matches!(v,"same-origin"|"none")) {return StatusCode::FORBIDDEN.into_response();}
    let result=state.core.store.lock().map_err(|_|"存储不可用".to_string()).and_then(|s|crate::agent_earth_models::data(&s,&id).map(|bytes|("model/gltf-binary".to_string(),bytes)));
    match result {Ok((mime,bytes))=>{
        let extension="glb";
        let disposition=if uri.query()==Some("download=1"){format!("attachment; filename=\"model.{extension}\"")}else{"inline".into()};
        Response::builder().header(header::CONTENT_TYPE,mime).header(header::CACHE_CONTROL,"no-store").header("X-Content-Type-Options","nosniff").header("Cross-Origin-Resource-Policy","same-origin").header(header::CONTENT_DISPOSITION,disposition).body(Body::from(bytes)).unwrap_or_else(|_|StatusCode::INTERNAL_SERVER_ERROR.into_response())
    },Err(_)=>StatusCode::NOT_FOUND.into_response()}
}

async fn static_asset(uri: Uri) -> Response {
    let requested = uri.path().trim_start_matches('/');
    let path = if requested.is_empty() {
        "index.html"
    } else {
        requested
    };
    let Some(asset) = UiAssets::get(path) else {
        return (StatusCode::NOT_FOUND, "Not found").into_response();
    };
    let mime = mime_guess::from_path(path).first_or_octet_stream();
    Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, mime.as_ref())
        .header(header::CACHE_CONTROL, "no-cache")
        .body(Body::from(asset.data))
        .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response())
}

#[derive(serde::Deserialize)]
struct EarthSubscription { project: String, account: String }
async fn earth_events(ConnectInfo(peer): ConnectInfo<SocketAddr>, headers: HeaderMap, State(state): State<WebState>, axum::extract::Query(query): axum::extract::Query<EarthSubscription>) -> Response {
    if authorize_root_install(peer,&headers).is_err() || headers.get("sec-fetch-site").and_then(|v|v.to_str().ok()).is_some_and(|v|!matches!(v,"same-origin"|"none")) { return StatusCode::FORBIDDEN.into_response(); }
    // Subscribe before the initial snapshot, so a concurrent commit cannot be missed.
    let receiver = crate::agent_earth::changes().subscribe();
    let allowed = state.core.store.lock().ok().is_some_and(|s| crate::agent_account::owner(&s).ok().as_deref()==Some(query.account.as_str()) && crate::agent_earth::get(&s,&query.project).is_ok());
    if !allowed { return StatusCode::FORBIDDEN.into_response(); }
    let stream = futures_util::stream::unfold((receiver,state.core,query,true), |(mut receiver,core,query,mut initial)| async move {
        loop {
            let value = if initial { initial=false; Some(json!({"resync":true})) } else {
                tokio::select! {
                    event = receiver.recv() => match event {
                        Ok(e) if e.owner==query.account && e.project==query.project => Some(e.value),
                        Ok(_) => None,
                        Err(broadcast::error::RecvError::Lagged(_)) => Some(json!({"resync":true})),
                        Err(_) => return None,
                    },
                    _ = tokio::time::sleep(std::time::Duration::from_secs(15)) => None,
                }
            };
            let current = core.store.lock().ok().is_some_and(|s|crate::agent_account::owner(&s).ok().as_deref()==Some(query.account.as_str()));
            if !current { return None; }
            let event = if let Some(value)=value { axum::response::sse::Event::default().event("scene").data(value.to_string()) } else { axum::response::sse::Event::default().comment("heartbeat") };
            return Some((Ok::<_,std::convert::Infallible>(event),(receiver,core,query,initial)));
        }
    });
    let mut response=axum::response::Sse::new(stream).into_response();
    response.headers_mut().insert("x-accel-buffering",header::HeaderValue::from_static("no"));
    response
}

async fn events_socket(ConnectInfo(peer): ConnectInfo<SocketAddr>, headers: HeaderMap, State(state): State<WebState>, upgrade: WebSocketUpgrade) -> Response {
    let allow_agent=authorize_root_install(peer,&headers).is_ok();
    upgrade.on_upgrade(move |socket| forward_events(socket, state.events.subscribe(),allow_agent,state.core.clone()))
}

async fn forward_events(mut socket: WebSocket, mut events: broadcast::Receiver<WebEvent>,allow_agent:bool,core:Arc<AppState>) {
    loop {
        tokio::select! {
            event = events.recv() => match event {
                Ok(event) => {
                    if event.event=="server-shutdown" {break;}
                    if event.event.starts_with("agent-") {
                        if !allow_agent {continue;}
                        let visible=event.payload["sessionId"].as_str().is_some_and(|session|core.store.lock().ok().is_some_and(|store|crate::agent_account::owns(&store,session)));
                        if !visible {continue;}
                    }
                    let Ok(text) = serde_json::to_string(&event) else { continue };
                    if socket.send(Message::Text(text.into())).await.is_err() { break; }
                }
                Err(broadcast::error::RecvError::Lagged(_)) => continue,
                Err(_) => break,
            },
            message = socket.next() => match message {
                Some(Ok(Message::Close(_))) | None | Some(Err(_)) => break,
                _ => {}
            }
        }
    }
}

type InvokeResponse = (StatusCode, Json<Value>);

fn ok<T: Serialize>(value: T) -> InvokeResponse {
    match serde_json::to_value(value) {
        Ok(result) => (
            StatusCode::OK,
            Json(json!({ "ok": true, "result": result })),
        ),
        Err(error) => fail(StatusCode::INTERNAL_SERVER_ERROR, error.to_string()),
    }
}

fn fail(status: StatusCode, error: impl Into<String>) -> InvokeResponse {
    (status, Json(json!({ "ok": false, "error": error.into() })))
}

fn arg<T: DeserializeOwned>(args: &Value, name: &str) -> Result<T, String> {
    serde_json::from_value(args.get(name).cloned().unwrap_or(Value::Null))
        .map_err(|error| format!("参数 {name} 无效：{error}"))
}

async fn invoke(
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    State(state): State<WebState>,
    AxumPath(command): AxumPath<String>,
    Json(args): Json<Value>,
) -> InvokeResponse {
    if command.starts_with("agent_") && authorize_root_install(peer, &headers).is_err() {
        return fail(
            StatusCode::FORBIDDEN,
            "智能体操作仅允许从 Keeper 本机同源页面执行",
        );
    }
    if command == "apply_app_update" {
        if authorize_root_install(peer, &headers).is_err() {
            return fail(StatusCode::FORBIDDEN, "只能从 Keeper 本机同源页面更新程序");
        }
    }
    if command == "install_root_certificate" {
        if let Err(error) = authorize_root_install(peer, &headers) {
            return fail(StatusCode::FORBIDDEN, error);
        }
    }
    match dispatch(&state, &command, args).await {
        Ok(value) => ok(value),
        Err(error) => fail(StatusCode::BAD_REQUEST, error),
    }
}

async fn upload_project_file(ConnectInfo(peer):ConnectInfo<SocketAddr>,headers:HeaderMap,State(state):State<WebState>,axum::extract::Query(args):axum::extract::Query<std::collections::HashMap<String,String>>,bytes:axum::body::Bytes)->InvokeResponse {
    if authorize_root_install(peer,&headers).is_err(){return fail(StatusCode::FORBIDDEN,"文件上传仅允许本机同源页面执行");}
    let result=tokio::task::spawn_blocking(move ||->Result<Value,String>{
        let store=state.core.store.lock().map_err(|e|e.to_string())?;
        let get=|key:&str|args.get(key).filter(|v|!v.is_empty()).ok_or_else(||format!("缺少参数：{key}"));
        if get("account")?!=&crate::agent_account::owner(&store)?{return Err("账号已切换，请重新打开上传窗口".into());}
        let project=get("projectId")?;
        let trashed:bool=store.conn.query_row("SELECT EXISTS(SELECT 1 FROM agent_project_trash WHERE project_id=?1)",[project],|r|r.get(0)).map_err(|e|e.to_string())?;
        if trashed{return Err("项目已在回收站中".into());}
        let directory:String=crate::agent_project_roots::resolve(&store,project,&json!({"rootId":args.get("rootId").map(String::as_str).unwrap_or("main")}))?;
        let root=cap_std::fs::Dir::open_ambient_dir(directory,cap_std::ambient_authority()).map_err(|_|"项目目录不可访问")?;
        crate::agent_actions::upload_entry(&root,get("parent")?,get("name")?,&bytes)?;
        Ok(json!({"uploaded":true,"bytes":bytes.len()}))
    }).await;
    match result {Ok(Ok(value))=>ok(value),Ok(Err(e))=>fail(StatusCode::BAD_REQUEST,e),Err(_)=>fail(StatusCode::INTERNAL_SERVER_ERROR,"上传保存失败")}
}

async fn upload_attachment(ConnectInfo(peer):ConnectInfo<SocketAddr>,headers:HeaderMap,State(state):State<WebState>,Json(args):Json<Value>)->InvokeResponse {
    if authorize_root_install(peer,&headers).is_err(){return fail(StatusCode::FORBIDDEN,"附件上传仅允许从 Keeper 本机同源页面执行");}
    match dispatch(&state,"agent_attachment_upload",args).await {Ok(value)=>ok(value),Err(error)=>fail(StatusCode::BAD_REQUEST,error)}
}

async fn restore_history(ConnectInfo(peer):ConnectInfo<SocketAddr>,headers:HeaderMap,State(state):State<WebState>,Json(args):Json<Value>)->InvokeResponse {
    if authorize_root_install(peer,&headers).is_err(){return fail(StatusCode::FORBIDDEN,"恢复备份仅允许从 Keeper 本机同源页面执行");}
    let core=state.core.clone();match tokio::task::spawn_blocking(move ||crate::agent_backup::restore(&core,&args)).await {
        Ok(Ok(result))=>{state.emit("keeper-history-restored",json!({}));ok(result)},
        Ok(Err(error))=>fail(StatusCode::BAD_REQUEST,error),Err(_)=>fail(StatusCode::INTERNAL_SERVER_ERROR,"恢复备份失败")
    }
}

fn authorize_root_install(peer: SocketAddr, headers: &HeaderMap) -> Result<(), String> {
    let host = headers
        .get(header::HOST)
        .and_then(|h| h.to_str().ok())
        .unwrap_or("");
    let url = reqwest::Url::parse(&format!("http://{host}"))
        .map_err(|_| "请从此电脑的 localhost 页面安装根证书")?;
    let local_host = url.host_str().is_some_and(|h| {
        h == "localhost" || h == "local.cangling.cn"
            || h.trim_matches(['[', ']'])
                .parse::<std::net::IpAddr>()
                .is_ok_and(|ip| ip.is_loopback())
    });
    if !peer.ip().is_loopback() || !local_host {
        return Err("仅允许从 Keeper 服务所在电脑的 localhost 页面安装根证书".into());
    }
    if let Some(origin) = headers.get(header::ORIGIN) {
        let origin = origin.to_str().map_err(|_| "无效页面来源")?;
        if origin != format!("http://{host}") && origin != format!("https://{host}") {
            return Err("证书安装请求必须来自 Keeper 自己的页面".into());
        }
    }
    Ok(())
}

async fn dispatch(state: &WebState, command: &str, args: Value) -> Result<Value, String> {
    let core = &state.core;
    if command.starts_with("agent_") {
        return crate::agent::dispatch(core.clone(), command, args, Arc::new(state.clone())).await;
    }
    match command {
        "shutdown_app" => {
            let repository_pause = crate::repo_activity::pause_if_idle()?;
            let sender = state
                .shutdown
                .lock()
                .map_err(|error| error.to_string())?
                .take()
                .ok_or("服务正在关闭")?;
            std::mem::forget(repository_pause);
            state.emit("service-shutdown", true);
            tokio::spawn(async move {
                // Give the HTTP response enough time to reach the browser
                // before stopping the listener.
                tokio::time::sleep(std::time::Duration::from_millis(200)).await;
                if MANAGED_SOCKETS.load(std::sync::atomic::Ordering::Relaxed) && std::env::var("KEEPER_SYSTEMD_SERVICE").as_deref()==Ok("cangling-keeper-local.service") {
                    let result=tokio::process::Command::new("systemctl").args(["--no-ask-password","--no-block","stop","cangling-keeper-http.socket","cangling-keeper-https.socket"]).status().await;
                    if !result.is_ok_and(|s|s.success()){crate::logging::error("停止 systemd socket 失败，请手动停止以避免重新激活");}
                }
                let _ = sender.send(());
            });
            value(())
        }
        "list_hosts" => {
            let store = core.store.lock().map_err(|e| e.to_string())?;
            value(store.list_hosts()?)
        }
        "add_host" => {
            let mut host: Host = arg(&args, "host")?;
            if host.id.is_empty() {
                host.id = Uuid::new_v4().to_string();
            }
            host.owned = true;
            host.validate()?;
            {
                core.store
                    .lock()
                    .map_err(|e| e.to_string())?
                    .add_host(&host)?;
            }
            if let Ok(remote_id) = push_host_to_server(core, &host).await {
                host.remote_id = remote_id;
            }
            value(host)
        }
        "update_host" => {
            let mut host: Host = arg(&args, "host")?;
            host.validate()?;
            {
                let store = core.store.lock().map_err(|e| e.to_string())?;
                let existing = store.get_host(&host.id)?;
                if !existing.owned {
                    return Err("该主机不是自己创建的，无法编辑".into());
                }
                host.remote_id = existing.remote_id;
                host.owned = existing.owned;
                store.update_host(&host)?;
            }
            let _ = push_host_to_server(core, &host).await;
            value(())
        }
        "delete_host" => {
            let id: String = arg(&args, "id")?;
            let host = {
                core.store
                    .lock()
                    .map_err(|e| e.to_string())?
                    .get_host(&id)?
            };
            if !host.owned {
                return Err("只能删除自己创建的主机".into());
            }
            core.store
                .lock()
                .map_err(|e| e.to_string())?
                .delete_host(&id)?;
            if !host.remote_id.is_empty() {
                let _ = delete_remote_host(core, &host.remote_id).await;
            }
            value(())
        }
        "ssh_execute" => {
            let host_id: String = arg(&args, "hostId")?;
            let command: String = arg(&args, "command")?;
            let (host, auth) = host_auth(core, &host_id)?;
            value(ssh::execute(&host, &command, &auth).await?)
        }
        "check_host_env" => {
            value(crate::check_host_env_core(core, &arg::<String>(&args, "hostId")?).await?)
        }
        "probe_cangling_update" => {
            value(crate::probe_cangling_update_core(core, &arg::<String>(&args, "hostId")?).await?)
        }
        "run_cangling_update" => value(
            crate::run_cangling_update_core(
                std::sync::Arc::new(state.clone()),
                core,
                arg(&args, "hostId")?,
                args.get("port")
                    .cloned()
                    .map(serde_json::from_value)
                    .transpose()
                    .map_err(|e| e.to_string())?
                    .flatten(),
            )
            .await?,
        ),
        "cluster_console_url" => {
            value(crate::cluster_console_url_core(core, &arg::<String>(&args, "hostId")?).await?)
        }
        "set_cangling_role" => value(
            crate::set_cangling_role_core(
                core,
                &arg::<String>(&args, "hostId")?,
                &arg::<String>(&args, "role")?,
                args.get("token")
                    .cloned()
                    .map(serde_json::from_value)
                    .transpose()
                    .map_err(|e| e.to_string())?,
                args.get("master")
                    .cloned()
                    .map(serde_json::from_value)
                    .transpose()
                    .map_err(|e| e.to_string())?,
                args.get("port")
                    .cloned()
                    .map(serde_json::from_value)
                    .transpose()
                    .map_err(|e| e.to_string())?,
            )
            .await?,
        ),
        "read_logs" => value(crate::logging::snapshot()?),
        "list_tunnels" => value(list_tunnels(core)?),
        "add_tunnel" => {
            let mut tunnel: Tunnel = arg(&args, "tunnel")?;
            if tunnel.id.is_empty() {
                tunnel.id = Uuid::new_v4().to_string();
            }
            tunnel.validate()?;
            {
                let store = core.store.lock().map_err(|e| e.to_string())?;
                tunnel.user_id = store
                    .get_setting(sync::SETTING_USER_ID)?
                    .and_then(|v| v.parse().ok())
                    .unwrap_or_default();
                store.add_tunnel(&tunnel)?;
            }
            if tunnel.tunnel_type == "ssh" {
                if let Ok((remote_id, user_id)) = push_tunnel_to_server(core, &tunnel).await {
                    tunnel.remote_id = remote_id;
                    tunnel.user_id = user_id;
                }
            }
            value(tunnel)
        }
        "update_tunnel" => {
            let mut tunnel: Tunnel = arg(&args, "tunnel")?;
            tunnel.validate()?;
            {
                let store = core.store.lock().map_err(|e| e.to_string())?;
                let existing = store.get_tunnel(&tunnel.id)?;
                tunnel.remote_id = existing.remote_id;
                tunnel.user_id = existing.user_id;
                store.update_tunnel(&tunnel)?;
                store.set_setting(&crate::tunnel_dirty_key(&tunnel.id), "1")?;
            }
            value(())
        }
        "upload_tunnel" => {
            crate::upload_tunnel_to_server(core, &arg::<String>(&args, "id")?).await?;
            value(())
        }
        "delete_tunnel" => {
            let id: String = arg(&args, "id")?;
            disconnect_tunnel(core, &id).ok();
            let tunnel = {
                core.store
                    .lock()
                    .map_err(|e| e.to_string())?
                    .get_tunnel(&id)?
            };
            core.store
                .lock()
                .map_err(|e| e.to_string())?
                .delete_tunnel(&id)?;
            if !tunnel.remote_id.is_empty() {
                let _ = delete_remote_tunnel(core, &tunnel.remote_id).await;
            }
            value(())
        }
        "parse_ssh_command" => value(crate::tunnel::parse_ssh_command(&arg::<String>(
            &args, "command",
        )?)?),
        "tunnel_connect" => {
            connect_tunnel(state, arg(&args, "tunnelId")?).await?;
            value(())
        }
        "tunnel_disconnect" => {
            disconnect_tunnel(core, &arg::<String>(&args, "tunnelId")?)?;
            value(())
        }
        "sync_certificates" => value(crate::certificate_sync::synchronize(core).await?),
        "list_certificates" => {
            let store = core.store.lock().map_err(|e| e.to_string())?;
            value(store.list_certificates()?)
        }
        "add_certificate" => {
            let cert =
                create_certificate(&core.data_dir.join("keys"), &arg::<String>(&args, "name")?)?;
            core.store
                .lock()
                .map_err(|e| e.to_string())?
                .add_certificate(&cert)?;
            value(cert)
        }
        "import_private_key" => {
            let cert = import_certificate(
                &core.data_dir.join("keys"),
                &arg::<String>(&args, "name")?,
                &arg::<String>(&args, "privateKey")?,
            )?;
            core.store
                .lock()
                .map_err(|e| e.to_string())?
                .add_certificate(&cert)?;
            value(cert)
        }
        "update_certificate_name" => {
            let id: String = arg(&args, "id")?;
            let name: String = arg(&args, "name")?;
            if name.trim().is_empty() {
                return Err("Certificate name is required".into());
            }
            let store = core.store.lock().map_err(|e| e.to_string())?;
            store.update_certificate_name(&id, name.trim())?;
            store.set_setting(&format!("certificate_name_changed:{id}"), name.trim())?;
            value(store.get_certificate(&id)?)
        }
        "delete_certificate" => {
            let id: String = arg(&args, "id")?;
            let store = core.store.lock().map_err(|e| e.to_string())?;
            let cert = store.get_certificate(&id)?;
            store.delete_certificate(&id)?;
            drop(store);
            let path = resolve_key_path(&core.data_dir, &cert.private_key_path);
            let _ = std::fs::remove_file(&path);
            let _ = std::fs::remove_file(format!("{}.pub", path.display()));
            value(())
        }
        "local_hostname" => value(local_hostname()),
        "start_terminal" => {
            let id = start_terminal(
                state,
                arg(&args, "hostId")?,
                arg(&args, "cols")?,
                arg(&args, "rows")?,
            )
            .await?;
            value(id)
        }
        "terminal_input" => {
            terminal_message(
                core,
                &arg::<String>(&args, "termId")?,
                TerminalMsg::Input(arg::<String>(&args, "data")?.into_bytes()),
            )?;
            value(())
        }
        "terminal_resize" => {
            terminal_message(
                core,
                &arg::<String>(&args, "termId")?,
                TerminalMsg::Resize(arg(&args, "cols")?, arg(&args, "rows")?),
            )?;
            value(())
        }
        "terminal_close" => {
            close_terminal(core, &arg::<String>(&args, "termId")?)?;
            value(())
        }
        "get_proxy_status" => value(current_proxy_status(core)?),
        "start_local_proxy" => value(start_local_proxy(state, arg(&args, "port")?).await?),
        "use_existing_proxy" => {
            value(use_existing_proxy(state, arg(&args, "host")?, arg(&args, "port")?).await?)
        }
        "check_proxy" => value(check_proxy(state).await?),
        "stop_proxy" => value(stop_proxy(state)?),
        "list_proxy_injections" => value(list_injections(core)?),
        "inject_proxy" => value(inject_proxy(state, arg(&args, "hostId")?).await?),
        "uninject_proxy" => {
            uninject_proxy(core, &arg::<String>(&args, "hostId")?)?;
            value(())
        }
        "get_login_status" => {
            crate::refresh_login_profile(core).await;
            let store = core.store.lock().map_err(|e| e.to_string())?;
            value(read_login_status(&store))
        }
        "set_login_server" => {
            let url=sync::normalize_server_url(&arg::<String>(&args,"serverUrl")?)?;
            let store=core.store.lock().map_err(|e|e.to_string())?;
            if store.get_setting(sync::SETTING_SERVER_URL)?.as_deref()!=Some(url.as_str()) {
                crate::agent_account::stop_tasks(core,&store)?;
                for key in [sync::SETTING_TOKEN,sync::SETTING_USERNAME,sync::SETTING_NICKNAME,sync::SETTING_USER_ID,sync::SETTING_AVATAR,sync::SETTING_AVATAR_CHECKED]{store.delete_setting(key)?;}
            }
            store.set_setting(sync::SETTING_SERVER_URL,&url)?;state.emit("keeper-account-changed",true);value(read_login_status(&store))
        }
        "login_captcha" => value(sync::login_captcha(&arg::<String>(&args,"serverUrl")?).await?),
        "login" => {
            let url: String = arg(&args, "serverUrl")?;
            let username: String = arg(&args, "username")?;
            let password: String = arg(&args, "password")?;
            let url=sync::normalize_server_url(&url)?;
            let code=args.get("code").and_then(serde_json::Value::as_str).unwrap_or("");
            let uuid=args.get("uuid").and_then(serde_json::Value::as_str).unwrap_or("");
            let data = sync::login_cis(&url, username.trim(), &password,code,uuid).await?;
            {
                let store = core.store.lock().map_err(|e| e.to_string())?;
                crate::agent_account::stop_tasks(core,&store)?;
                store.set_setting(sync::SETTING_SERVER_URL, url.trim())?;
                store.set_setting(sync::SETTING_TOKEN, &data.token)?;
                store.set_setting(sync::SETTING_USERNAME, &data.user_name)?;
                store.set_setting(sync::SETTING_NICKNAME, &data.nick_name)?;
                store.delete_setting(sync::SETTING_AVATAR)?;store.delete_setting(sync::SETTING_AVATAR_CHECKED)?;
                store.set_setting(sync::SETTING_USER_ID, &data.user_id.to_string())?;
            }
            state.emit("keeper-account-changed",true);
            let agent_core=core.clone();let agent_state=state.clone();tokio::spawn(async move{if crate::cis_agents::refresh(&agent_core).await.is_ok(){agent_state.emit("keeper-agent-catalog",true);}});
            let refresh_core=core.clone();let refresh_state=state.clone();tokio::spawn(async move{if crate::cis_models::refresh(&refresh_core).await.is_ok(){refresh_state.emit("keeper-model-catalog",true);}});
            let mcp_core=core.clone();let mcp_state=state.clone();tokio::spawn(async move{if crate::cis_mcps::refresh(&mcp_core,true).await.is_ok(){mcp_state.emit("keeper-mcp-catalog",true);}});
            let _ = sync_now(core).await;
            let store = core.store.lock().map_err(|e| e.to_string())?;
            value(read_login_status(&store))
        }
        "logout" => {
            let store = core.store.lock().map_err(|e| e.to_string())?;
            crate::agent_account::stop_tasks(core,&store)?;
            for key in [
                sync::SETTING_TOKEN,
                sync::SETTING_USERNAME,
                sync::SETTING_NICKNAME,
                sync::SETTING_AVATAR,
                sync::SETTING_AVATAR_CHECKED,
                sync::SETTING_USER_ID,
            ] {
                store.delete_setting(key)?;
            }
            state.emit("keeper-account-changed",true);
            value(read_login_status(&store))
        }
        "sync_hosts" | "sync_public_hosts" => {
            sync_now(core).await?;
            value(())
        }
        "repo_status" => value(crate::repo::web_repo_status(core)),
        "sync_software_set" => value(
            crate::repo::web_sync_software_set(
                std::sync::Arc::new(state.clone()),
                core,
                arg(&args, "setName")?,
            )
            .await?,
        ),
        "list_software_sets" => value(crate::repo::web_list_software_sets(core)?),
        "add_software_set" => value(crate::repo::web_add_software_set(
            core,
            arg(&args, "setName")?,
            arg(&args, "kind")?,
            arg(&args, "gitUrl")?,
            arg(&args, "gitUsername")?,
            arg(&args, "gitToken")?,
            arg(&args, "gitBranch")?,
        )?),
        "update_software_set" => value(crate::repo::web_update_software_set(
            core,
            arg(&args, "setName")?,
            arg(&args, "kind")?,
            arg(&args, "gitUrl")?,
            arg(&args, "gitUsername")?,
            arg(&args, "gitToken")?,
            arg(&args, "gitBranch")?,
        )?),
        "remove_software_set" => value(crate::repo::web_remove_software_set(
            core,
            arg(&args, "setName")?,
        )?),
        "select_software_set" => value(crate::repo::web_select_software_set(
            core,
            arg(&args, "setName")?,
        )?),
        "list_repo_files" => value(crate::repo::web_list_repo_files(core, arg(&args, "path")?)?),
        "read_repo_file" => value(crate::repo::web_read_repo_file(core, arg(&args, "path")?)?),
        "preview_host_software_sync" => {
            value(crate::host_sync::web_preview_host_software_sync(core)?)
        }
        "sync_host_software" => value(
            crate::host_sync::web_sync_host_software(
                std::sync::Arc::new(state.clone()),
                core,
                arg(&args, "hostId")?,
                args.get("paths")
                    .cloned()
                    .map(serde_json::from_value)
                    .transpose()
                    .map_err(|e| e.to_string())?
                    .flatten(),
            )
            .await?,
        ),
        "open_local_path" => {
            crate::open_local_path(arg(&args, "path")?)?;
            value(())
        }
        "open_url" => {
            crate::open_url(arg(&args, "url")?)?;
            value(())
        }
        "get_root_certificate_status" => value(
            tokio::task::spawn_blocking(crate::root_certificate::status)
                .await
                .map_err(|e| e.to_string())??,
        ),
        "install_root_certificate" => {
            if !arg::<bool>(&args, "confirmed")? {
                return Err("请先确认安装根证书".into());
            }
            value(
                tokio::task::spawn_blocking(crate::root_certificate::install)
                    .await
                    .map_err(|e| e.to_string())??,
            )
        }
        "apply_app_update" => {
            let (_, latest) = crate::app_update::prepare(&core.data_dir, |progress| {
                state.emit("app-update-progress", progress)
            })
            .await?;
            tokio::spawn(async {
                tokio::time::sleep(std::time::Duration::from_millis(700)).await;
                std::process::exit(0);
            });
            value(json!({"restarting":true,"latest":latest}))
        }
        "app_update_result" => {
            let path = core.data_dir.join("app-update-result.json");
            let result: Value = std::fs::read(&path)
                .ok()
                .and_then(|b| serde_json::from_slice(&b).ok())
                .unwrap_or(Value::Null);
            value(result)
        }
        "check_app_update" => value(crate::app_update::check().await?),
        _ => Err(format!("Web 模式暂不支持命令：{command}")),
    }
}

fn value<T: Serialize>(value: T) -> Result<Value, String> {
    serde_json::to_value(value).map_err(|error| error.to_string())
}

fn host_auth(core: &AppState, host_id: &str) -> Result<(Host, ResolvedAuth), String> {
    let store = core.store.lock().map_err(|e| e.to_string())?;
    let host = store.get_host(host_id)?;
    let auth = resolve_auth(&store, &host.auth, &core.data_dir)?;
    Ok((host, auth))
}

fn list_tunnels(core: &AppState) -> Result<Vec<TunnelInfo>, String> {
    let tunnels = core
        .store
        .lock()
        .map_err(|e| e.to_string())?
        .list_tunnels()?;
    let active = core.active_tunnels.lock().map_err(|e| e.to_string())?;
    Ok(tunnels
        .into_iter()
        .map(|tunnel| TunnelInfo {
            diagnostic: core
                .tunnel_diagnostics
                .lock()
                .ok()
                .and_then(|items| items.get(&tunnel.id).cloned()),
            active: active.contains_key(&tunnel.id),
            tunnel,
        })
        .collect())
}

fn report_tunnel(state: &WebState, id: &str, run_id: &str, phase: &str, message: &str) {
    let message = message.chars().take(2000).collect::<String>();
    let diagnostic = crate::tunnel::TunnelDiagnostic {
        run_id: run_id.into(),
        phase: phase.into(),
        message: message.clone(),
        updated_at: chrono::Local::now().format("%Y-%m-%d %H:%M:%S").to_string(),
    };
    let Ok(mut diagnostics) = state.core.tunnel_diagnostics.lock() else {
        return;
    };
    if diagnostics
        .get(id)
        .is_some_and(|entry| entry.run_id != run_id)
    {
        return;
    }
    diagnostics.insert(id.into(), diagnostic.clone());
    drop(diagnostics);
    let line = format!("隧道 {id} [{phase}] {message}");
    if phase == "error" {
        crate::logging::error(&line);
    } else {
        crate::logging::info(&line);
    }
    state.emit(
        "tunnel-diagnostic",
        json!({"id": id, "diagnostic": diagnostic}),
    );
}

async fn connect_tunnel(state: &WebState, tunnel_id: String) -> Result<(), String> {
    if state
        .core
        .active_tunnels
        .lock()
        .map_err(|e| e.to_string())?
        .contains_key(&tunnel_id)
    {
        return Err("Tunnel is already connected".into());
    }
    let run_id = Uuid::new_v4().to_string();
    state
        .core
        .tunnel_diagnostics
        .lock()
        .map_err(|e| e.to_string())?
        .remove(&tunnel_id);
    report_tunnel(state, &tunnel_id, &run_id, "starting", "正在启动隧道…");
    let web = state.clone();
    let id = tunnel_id.clone();
    let generation = run_id.clone();
    let reporter: crate::websocket_tunnel::Reporter =
        Arc::new(move |phase, message| report_tunnel(&web, &id, &generation, phase, message));
    let result = connect_tunnel_inner(state, tunnel_id.clone(), reporter).await;
    match &result {
        Ok(()) => {
            let starting = state
                .core
                .tunnel_diagnostics
                .lock()
                .ok()
                .and_then(|d| d.get(&tunnel_id).cloned())
                .is_some_and(|d| d.phase == "starting");
            if starting {
                report_tunnel(
                    state,
                    &tunnel_id,
                    &run_id,
                    "listening",
                    "监听已建立，等待访问；WSS 隧道将在有连接时握手",
                );
            }
        }
        Err(error) => report_tunnel(state, &tunnel_id, &run_id, "error", error),
    }
    result
}

async fn connect_tunnel_inner(
    state: &WebState,
    tunnel_id: String,
    reporter: crate::websocket_tunnel::Reporter,
) -> Result<(), String> {
    if state
        .core
        .active_tunnels
        .lock()
        .map_err(|e| e.to_string())?
        .contains_key(&tunnel_id)
    {
        return Err("Tunnel is already connected".into());
    }
    let (tunnel, auth) = {
        let store = state.core.store.lock().map_err(|e| e.to_string())?;
        let tunnel = store.get_tunnel(&tunnel_id)?;
        let auth = resolve_auth(&store, &tunnel.auth, &state.core.data_dir)?;
        (tunnel, auth)
    };
    let web = state.clone();
    if tunnel.tunnel_type == "websocket" {
        let endpoint = reqwest::Url::parse(&tunnel.websocket_url)
            .ok()
            .map(|mut url| {
                let _ = url.set_username("");
                let _ = url.set_password(None);
                url.set_query(None);
                url.set_fragment(None);
                url.to_string()
            })
            .unwrap_or_else(|| "（URL 无效）".into());
        let listener_host = if tunnel.direction == "remote" {
            &tunnel.remote_host
        } else {
            &tunnel.local_host
        };
        crate::logging::info(&format!(
            "隧道 {tunnel_id} WSS 配置：入口 {endpoint}；监听位置 {}；监听地址 {}:{}",
            if tunnel.direction == "remote" {
                "远程 SSH 主机"
            } else {
                "本机"
            },
            listener_host,
            tunnel.local_port
        ));
        let ResolvedAuth::Key(key) = auth else {
            return Err("WebSocket tunnel requires certificate authentication".into());
        };
        let rx = register_active_tunnel(&state.core, &tunnel_id)?;
        if tunnel.direction == "remote" {
            let established =
                crate::websocket_tunnel::establish_reverse(&tunnel, &key, Some(reporter.clone()))
                    .await;
            match established {
                Ok(established) => tokio::spawn(async move {
                    crate::websocket_tunnel::hold_reverse(established, rx).await;
                    tunnel_finished(&web, &tunnel_id);
                }),
                Err(error) => {
                    state
                        .core
                        .active_tunnels
                        .lock()
                        .map_err(|e| e.to_string())?
                        .remove(&tunnel_id);
                    return Err(error);
                }
            };
        } else {
            let established =
                crate::websocket_tunnel::establish(&tunnel, &key, Some(reporter.clone())).await;
            match established {
                Ok(established) => tokio::spawn(async move {
                    crate::websocket_tunnel::accept_loop(established, rx).await;
                    tunnel_finished(&web, &tunnel_id);
                }),
                Err(error) => {
                    state
                        .core
                        .active_tunnels
                        .lock()
                        .map_err(|e| e.to_string())?
                        .remove(&tunnel_id);
                    return Err(error);
                }
            };
        }
    } else if tunnel.direction == "remote" {
        let established = ssh::establish_reverse_tunnel(&tunnel, &auth).await?;
        let rx = register_active_tunnel(&state.core, &tunnel_id)?;
        tokio::spawn(async move {
            ssh::hold_inject(established, rx).await;
            tunnel_finished(&web, &tunnel_id);
        });
    } else {
        let established = ssh::establish_tunnel(&tunnel, &auth).await?;
        let rx = register_active_tunnel(&state.core, &tunnel_id)?;
        let remote_host = tunnel.remote_host;
        let remote_port = tunnel.remote_port;
        tokio::spawn(async move {
            ssh::accept_loop(established, remote_host, remote_port, rx).await;
            tunnel_finished(&web, &tunnel_id);
        });
    }
    Ok(())
}

fn register_active_tunnel(
    core: &AppState,
    tunnel_id: &str,
) -> Result<tokio::sync::oneshot::Receiver<()>, String> {
    let (tx, rx) = tokio::sync::oneshot::channel();
    let mut active = core.active_tunnels.lock().map_err(|e| e.to_string())?;
    if active.contains_key(tunnel_id) {
        return Err("Tunnel is already connected".into());
    }
    active.insert(tunnel_id.to_string(), tx);
    Ok(rx)
}

fn tunnel_finished(state: &WebState, tunnel_id: &str) {
    if let Ok(mut active) = state.core.active_tunnels.lock() {
        active.remove(tunnel_id);
    }
    if let Ok(mut diagnostics) = state.core.tunnel_diagnostics.lock() {
        if let Some(entry) = diagnostics.get_mut(tunnel_id) {
            entry.run_id = Uuid::new_v4().to_string();
            entry.updated_at = chrono::Local::now().format("%Y-%m-%d %H:%M:%S").to_string();
            if entry.phase != "error" {
                entry.phase = "stopped".into();
                entry.message = "隧道监听已停止".into();
            }
        }
    }
    crate::logging::info(&format!("隧道 {tunnel_id} 监听已停止"));
    state.emit("tunnel-stopped", tunnel_id);
}

fn disconnect_tunnel(core: &AppState, id: &str) -> Result<(), String> {
    let mut active = core.active_tunnels.lock().map_err(|e| e.to_string())?;
    let tx = active.remove(id).ok_or("Tunnel is not connected")?;
    let _ = tx.send(());
    Ok(())
}

async fn start_terminal(
    state: &WebState,
    host_id: String,
    cols: u32,
    rows: u32,
) -> Result<String, String> {
    let (host, auth) = host_auth(&state.core, &host_id)?;
    let pty = ssh::open_pty(&host, &auth, cols, rows).await?;
    let id = Uuid::new_v4().to_string();
    let (input_tx, input_rx) = tokio::sync::mpsc::unbounded_channel();
    let (cancel_tx, cancel_rx) = tokio::sync::oneshot::channel();
    state
        .core
        .active_terminals
        .lock()
        .map_err(|e| e.to_string())?
        .insert(
            id.clone(),
            TerminalHandle {
                input_tx,
                cancel_tx,
            },
        );
    let web = state.clone();
    let task_id = id.clone();
    tokio::spawn(async move {
        let event_state = web.clone();
        ssh::terminal_loop_with(pty, input_rx, cancel_rx, task_id.clone(), move |data| {
            event_state.emit("terminal-data", data)
        })
        .await;
        if let Ok(mut terminals) = web.core.active_terminals.lock() {
            terminals.remove(&task_id);
        }
        web.emit("terminal-closed", task_id);
    });
    Ok(id)
}

fn terminal_message(core: &AppState, id: &str, message: TerminalMsg) -> Result<(), String> {
    let terminals = core.active_terminals.lock().map_err(|e| e.to_string())?;
    terminals
        .get(id)
        .ok_or("Terminal session not found")?
        .input_tx
        .send(message)
        .map_err(|e| e.to_string())
}

fn close_terminal(core: &AppState, id: &str) -> Result<(), String> {
    let handle = core
        .active_terminals
        .lock()
        .map_err(|e| e.to_string())?
        .remove(id)
        .ok_or("Terminal session not found")?;
    let _ = handle.cancel_tx.send(());
    Ok(())
}

async fn start_local_proxy(
    state: &WebState,
    port: u16,
) -> Result<crate::proxy::ProxyStatus, String> {
    proxy::validate_port(port)?;
    {
        let mut runtime = state.core.proxy.lock().map_err(|e| e.to_string())?;
        stop_local_locked(&mut runtime);
    }
    let listener = proxy::bind_local(port).await?;
    let (tx, rx) = tokio::sync::oneshot::channel();
    tokio::spawn(proxy::accept_loop(listener, rx));
    let probe = proxy::probe_proxy("127.0.0.1", port).await;
    let mut settings = ProxySettings {
        mode: "local".into(),
        host: "127.0.0.1".into(),
        port,
        enabled: true,
        ..Default::default()
    };
    apply_probe(&mut settings, probe);
    {
        let mut runtime = state.core.proxy.lock().map_err(|e| e.to_string())?;
        runtime.settings = settings.clone();
        runtime.stop_tx = Some(tx);
    }
    persist_proxy(&state.core, &settings)?;
    let status = current_proxy_status(&state.core)?;
    state.emit("proxy-status", &status);
    Ok(status)
}

async fn use_existing_proxy(
    state: &WebState,
    host: String,
    port: u16,
) -> Result<crate::proxy::ProxyStatus, String> {
    proxy::validate_host(&host)?;
    proxy::validate_port(port)?;
    {
        let mut runtime = state.core.proxy.lock().map_err(|e| e.to_string())?;
        stop_local_locked(&mut runtime);
    }
    let probe = proxy::probe_proxy(&host, port).await;
    let mut settings = ProxySettings {
        mode: "existing".into(),
        host,
        port,
        enabled: probe.reachable && (probe.http || probe.socks5),
        ..Default::default()
    };
    apply_probe(&mut settings, probe);
    {
        let mut runtime = state.core.proxy.lock().map_err(|e| e.to_string())?;
        runtime.settings = settings.clone();
        runtime.stop_tx = None;
    }
    persist_proxy(&state.core, &settings)?;
    let status = current_proxy_status(&state.core)?;
    state.emit("proxy-status", &status);
    Ok(status)
}

async fn check_proxy(state: &WebState) -> Result<crate::proxy::ProxyStatus, String> {
    let (mode, host, port) = {
        let runtime = state.core.proxy.lock().map_err(|e| e.to_string())?;
        (
            runtime.settings.mode.clone(),
            runtime.settings.host.clone(),
            runtime.settings.port,
        )
    };
    if port == 0 || mode.is_empty() {
        return current_proxy_status(&state.core);
    }
    let host = if mode == "local" {
        "127.0.0.1".into()
    } else {
        host
    };
    let probe = proxy::probe_proxy(&host, port).await;
    let settings = {
        let mut runtime = state.core.proxy.lock().map_err(|e| e.to_string())?;
        apply_probe(&mut runtime.settings, probe);
        if mode == "existing" {
            runtime.settings.enabled = runtime.settings.last_reachable
                && (runtime.settings.last_http || runtime.settings.last_socks5);
        }
        runtime.settings.clone()
    };
    persist_proxy(&state.core, &settings)?;
    let status = current_proxy_status(&state.core)?;
    state.emit("proxy-status", &status);
    Ok(status)
}

fn stop_proxy(state: &WebState) -> Result<crate::proxy::ProxyStatus, String> {
    let settings = {
        let mut runtime = state.core.proxy.lock().map_err(|e| e.to_string())?;
        stop_local_locked(&mut runtime);
        runtime.settings.enabled = false;
        runtime.settings.last_reachable = false;
        runtime.settings.last_http = false;
        runtime.settings.last_socks5 = false;
        runtime.settings.last_message = "已停止".into();
        runtime.settings.last_checked_at = proxy::now_unix();
        runtime.settings.clone()
    };
    persist_proxy(&state.core, &settings)?;
    let status = current_proxy_status(&state.core)?;
    state.emit("proxy-status", &status);
    Ok(status)
}

fn list_injections(core: &AppState) -> Result<Vec<Value>, String> {
    let injected = core.injected_proxies.lock().map_err(|e| e.to_string())?;
    Ok(injected.iter().map(|(host_id, handle)| json!({ "hostId": host_id, "active": true, "remotePort": handle.remote_port, "localEndpoint": handle.local_endpoint })).collect())
}

async fn inject_proxy(state: &WebState, host_id: String) -> Result<Value, String> {
    if state
        .core
        .injected_proxies
        .lock()
        .map_err(|e| e.to_string())?
        .contains_key(&host_id)
    {
        return Err("代理已注入该主机".into());
    }
    let mut status = current_proxy_status(&state.core)?;
    if !status.enabled || !status.reachable || !(status.http || status.socks5) {
        status = check_proxy(state).await?;
    }
    if !status.enabled || !status.reachable || !(status.http || status.socks5) {
        return Err("请先在「代理」面板启用并检测可用的代理".into());
    }
    let (host, auth) = host_auth(&state.core, &host_id)?;
    let remote_port = host.inject_remote_port_or_default();
    let local_endpoint = status.endpoint.clone();
    let established =
        match ssh::establish_inject(&host, &auth, &status.host, status.port, remote_port).await {
            Ok(established) => established,
            Err(error) => {
                if crate::fetch_latest_version(&state.core, &host_id, remote_port)
                    .await
                    .is_ok()
                {
                    let info = json!({
                        "hostId": host_id,
                        "active": true,
                        "remotePort": remote_port,
                        "localEndpoint": "远端现有代理",
                    });
                    state
                        .core
                        .injected_proxies
                        .lock()
                        .map_err(|e| e.to_string())?
                        .insert(
                            host_id,
                            InjectedHandle {
                                stop_tx: None,
                                remote_port,
                                local_endpoint: "远端现有代理".into(),
                            },
                        );
                    state.emit("proxy-injection", &info);
                    return Ok(info);
                }
                return Err(error);
            }
        };
    let (tx, rx) = tokio::sync::oneshot::channel();
    state
        .core
        .injected_proxies
        .lock()
        .map_err(|e| e.to_string())?
        .insert(
            host_id.clone(),
            InjectedHandle {
                stop_tx: Some(tx),
                remote_port,
                local_endpoint: local_endpoint.clone(),
            },
        );
    let web = state.clone();
    let task_id = host_id.clone();
    tokio::spawn(async move {
        ssh::hold_inject(established, rx).await;
        if let Ok(mut injected) = web.core.injected_proxies.lock() {
            injected.remove(&task_id);
        }
        web.emit(
            "proxy-injection",
            json!({ "hostId": task_id, "active": false, "remotePort": remote_port, "localEndpoint": "" }),
        );
    });
    let info = json!({
        "hostId": host_id,
        "active": true,
        "remotePort": remote_port,
        "localEndpoint": local_endpoint,
    });
    state.emit("proxy-injection", &info);
    Ok(info)
}

fn uninject_proxy(core: &AppState, host_id: &str) -> Result<(), String> {
    let mut injected = core.injected_proxies.lock().map_err(|e| e.to_string())?;
    if injected
        .get(host_id)
        .is_some_and(|handle| handle.stop_tx.is_none())
    {
        return Err("该代理由外部连接注入，无法在此处关闭".into());
    }
    let handle = injected.remove(host_id).ok_or("该主机未注入代理")?;
    if let Some(tx) = handle.stop_tx {
        let _ = tx.send(());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn root_certificate_install_requires_local_peer_and_same_origin() {
        let mut headers = HeaderMap::new();
        headers.insert(header::HOST, "127.0.0.1:4301".parse().unwrap());
        headers.insert(header::ORIGIN, "http://127.0.0.1:4301".parse().unwrap());
        assert!(authorize_root_install("127.0.0.1:1234".parse().unwrap(), &headers).is_ok());
        assert!(authorize_root_install("192.0.2.10:1234".parse().unwrap(), &headers).is_err());
        headers.insert(header::ORIGIN, "https://other.example".parse().unwrap());
        assert!(authorize_root_install("127.0.0.1:1234".parse().unwrap(), &headers).is_err());
        headers.insert(header::HOST, "local.cangling.cn".parse().unwrap());
        headers.insert(header::ORIGIN, "https://local.cangling.cn".parse().unwrap());
        assert!(authorize_root_install("127.0.0.1:1234".parse().unwrap(), &headers).is_ok());
        assert!(authorize_root_install("192.0.2.10:1234".parse().unwrap(), &headers).is_err());
        headers.insert(header::ORIGIN, "https://other.example".parse().unwrap());
        assert!(authorize_root_install("127.0.0.1:1234".parse().unwrap(), &headers).is_err());
        headers.remove(header::ORIGIN);
        headers.insert(header::HOST, "other.example:4301".parse().unwrap());
        assert!(authorize_root_install("127.0.0.1:1234".parse().unwrap(), &headers).is_err());
    }

    #[test]
    fn embedded_web_ui_contains_adapter() {
        assert!(UiAssets::get("index.html").is_some());
        assert!(UiAssets::get("web-adapter.js").is_some());
    }

    #[test]
    fn default_server_is_loopback_only() {
        let address: SocketAddr = listen_from_args().unwrap().parse().unwrap();
        assert!(address.ip().is_loopback());
        assert_eq!(address.port(),7801);
    }
}
