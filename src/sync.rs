use std::path::Path;

use serde::{Deserialize, Deserializer, Serialize};

use crate::auth::Auth;
use crate::certificate::Certificate;
use crate::host::Host;
use crate::store::Store;
use crate::tunnel::Tunnel;
use uuid::Uuid;

pub const DEFAULT_SERVER_URL: &str = "https://train.cangling.cn/ib/";

pub const SETTING_SERVER_URL: &str = "server_url";
pub const SETTING_TOKEN: &str = "login_token";
pub const SETTING_NICKNAME: &str = "login_nickname";
pub const SETTING_USERNAME: &str = "login_username";
pub const SETTING_AVATAR: &str = "login_avatar";
pub const SETTING_AVATAR_CHECKED: &str = "login_avatar_checked";
pub const SETTING_USER_ID: &str = "login_user_id";

/// Generic server response envelope: `{ code, message, success, data }`.
#[derive(Debug, Deserialize)]
struct ApiEnvelope {
    #[serde(default, deserialize_with = "null_to_default")]
    code: i32,
    #[serde(default, deserialize_with = "null_to_default")]
    message: String,
    #[serde(default, deserialize_with = "null_to_default")]
    success: bool,
    #[serde(default)]
    data: Option<serde_json::Value>,
}

/// A host as stored on the server (matches `CanglingHostEntity` camelCase JSON).
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncHost {
    #[serde(default, deserialize_with = "null_to_default")]
    pub id: String,
    #[serde(default, deserialize_with = "null_to_default")]
    pub name: String,
    #[serde(default, deserialize_with = "null_to_default")]
    pub hostname: String,
    #[serde(default, deserialize_with = "null_to_default")]
    pub port: u16,
    #[serde(default, deserialize_with = "null_to_default")]
    pub update_port: u16,
    #[serde(default, deserialize_with = "null_to_default")]
    pub update_role: String,
    #[serde(default, deserialize_with = "null_to_default")]
    pub username: String,
    #[serde(default, deserialize_with = "null_to_default")]
    pub auth_method: String,
    #[serde(default)]
    pub password: Option<String>,
    #[serde(default)]
    pub private_key: Option<String>,
    #[serde(default)]
    pub public_key: Option<String>,
    #[serde(default, deserialize_with = "null_to_default")]
    pub inject_remote_port: u16,
    #[serde(default)]
    pub catalog: Option<String>,
    #[serde(default, deserialize_with = "null_to_default")]
    pub is_public: u8,
    /// Whether this host belongs to the currently logged-in user.
    #[serde(default, deserialize_with = "null_to_default")]
    pub mine: bool,
}

/// A tunnel as stored by the synchronization service.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncTunnel {
    #[serde(default, deserialize_with = "null_to_default")]
    pub id: String,
    #[serde(default, deserialize_with = "null_to_default")]
    pub user_id: i64,
    #[serde(default, deserialize_with = "null_to_default")]
    pub name: String,
    #[serde(default, deserialize_with = "null_to_default")]
    pub tunnel_type: String,
    #[serde(default, deserialize_with = "null_to_default")]
    pub websocket_url: String,
    #[serde(default, deserialize_with = "null_to_default")]
    pub direction: String,
    #[serde(default, deserialize_with = "null_to_default")]
    pub local_host: String,
    #[serde(default, deserialize_with = "null_to_default")]
    pub local_port: u16,
    #[serde(default, deserialize_with = "null_to_default")]
    pub remote_host: String,
    #[serde(default, deserialize_with = "null_to_default")]
    pub remote_port: u16,
    #[serde(default, deserialize_with = "null_to_default")]
    pub ssh_host: String,
    #[serde(default, deserialize_with = "null_to_default")]
    pub ssh_port: u16,
    #[serde(default, deserialize_with = "null_to_default")]
    pub username: String,
    #[serde(default, deserialize_with = "null_to_default")]
    pub auth_method: String,
    #[serde(default)]
    pub password: Option<String>,
    #[serde(default)]
    pub private_key: Option<String>,
    #[serde(default)]
    pub public_key: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LoginData {
    #[serde(default, deserialize_with = "null_to_default")]
    pub token: String,
    #[serde(default, deserialize_with = "null_to_default")]
    pub user_name: String,
    #[serde(default, deserialize_with = "null_to_default")]
    pub nick_name: String,
    #[serde(default, deserialize_with = "null_to_default")]
    pub user_id: i64,
}

/// Server rows created before a schema change may contain explicit NULLs.
/// Serde's `default` handles missing fields but not NULL, so normalize both.
fn null_to_default<'de, D, T>(deserializer: D) -> Result<T, D::Error>
where
    D: Deserializer<'de>,
    T: Deserialize<'de> + Default,
{
    Ok(Option::<T>::deserialize(deserializer)?.unwrap_or_default())
}

#[derive(Debug, Deserialize)]
struct HostListData {
    #[serde(default, deserialize_with = "null_to_default")]
    hosts: Vec<SyncHost>,
}

#[derive(Debug, Deserialize)]
struct SaveHostData {
    #[serde(default)]
    host: Option<SyncHost>,
}

#[derive(Debug, Deserialize)]
struct TunnelListData {
    #[serde(default, deserialize_with = "null_to_default")]
    tunnels: Vec<SyncTunnel>,
}

#[derive(Debug, Deserialize)]
struct SaveTunnelData {
    #[serde(default)]
    tunnel: Option<SyncTunnel>,
}

fn base_url(server_url: &str) -> String {
    server_url.trim_end_matches('/').to_string()
}

fn client() -> Result<reqwest::Client, String> {
    // The server uses a self-signed certificate, accept it the same way the
    // existing update/self-update code does.
    reqwest::Client::builder()
        .danger_accept_invalid_certs(true)
        .connect_timeout(std::time::Duration::from_secs(15))
        .timeout(std::time::Duration::from_secs(120))
        .build()
        .map_err(|e| e.to_string())
}

async fn unwrap_envelope<T>(text: String) -> Result<T, String>
where
    T: for<'de> Deserialize<'de>,
{
    let env: ApiEnvelope =
        serde_json::from_str(&text).map_err(|e| format!("解析服务器响应失败: {e}"))?;
    if !env.success || env.code != 200 {
        let msg = if env.message.is_empty() {
            format!("服务器错误 code={}", env.code)
        } else {
            env.message
        };
        return Err(msg);
    }
    let data = env.data.ok_or_else(|| "服务器返回空数据".to_string())?;
    serde_json::from_value::<T>(data).map_err(|e| format!("解析服务器数据失败: {e}"))
}

pub fn normalize_server_url(value: &str)->Result<String,String>{
    let parsed=reqwest::Url::parse(value.trim()).map_err(|_|"请输入有效的 CIS Server URL（http:// 或 https://）")?;
    if !matches!(parsed.scheme(),"http"|"https") || parsed.host_str().is_none() || !parsed.username().is_empty() || parsed.password().is_some() || parsed.query().is_some() || parsed.fragment().is_some(){return Err("服务器地址不允许包含凭证、查询参数或片段".into());}
    Ok(parsed.to_string().trim_end_matches('/').to_owned())
}
pub async fn login(server_url: &str, username: &str, password: &str) -> Result<LoginData, String> {
    login_cis(server_url,username,password,"", "").await
}
pub async fn login_cis(server_url:&str,username:&str,password:&str,code:&str,uuid:&str)->Result<LoginData,String>{
    let base=normalize_server_url(server_url)?;
    let url = format!("{}/api/v1/keeper/login", base);
    let body = serde_json::json!({ "userName": username, "password": password,"loginType":"00","code":code,"uuid":uuid });
    let resp = client()?
        .post(&url)
        .json(&body)
        .send()
        .await
        .map_err(|e| format!("登录请求失败: {e}"))?;
    let text = resp.text().await.map_err(|e| e.to_string())?;
    let data=unwrap_envelope::<LoginData>(text).await?;
    if data.token.is_empty(){return Err("CIS 未返回有效的登录凭证".into());}Ok(data)
}
pub async fn login_captcha(server:&str)->Result<serde_json::Value,String>{
    let response=client()?.get(format!("{}/api/v1/keeper/captcha",normalize_server_url(server)?)).send().await.map_err(|e|e.to_string())?;
    unwrap_envelope(response.text().await.map_err(|e|e.to_string())?).await
}

pub async fn pull_hosts(server_url: &str, token: &str) -> Result<Vec<SyncHost>, String> {
    let url = format!("{}/api/v1/keeper/host/list", base_url(server_url));
    let resp = client()?
        .get(&url)
        .header("API-TOKEN", token)
        .send()
        .await
        .map_err(|e| format!("拉取主机列表失败: {e}"))?;
    let text = resp.text().await.map_err(|e| e.to_string())?;
    let data: HostListData = unwrap_envelope(text).await?;
    Ok(data.hosts)
}

pub async fn push_host(server_url: &str, token: &str, host: &SyncHost) -> Result<SyncHost, String> {
    let url = format!("{}/api/v1/keeper/host/save", base_url(server_url));
    let body = serde_json::json!({ "host": host });
    let resp = client()?
        .post(&url)
        .header("API-TOKEN", token)
        .json(&body)
        .send()
        .await
        .map_err(|e| format!("保存主机到服务器失败: {e}"))?;
    let text = resp.text().await.map_err(|e| e.to_string())?;
    let data: SaveHostData = unwrap_envelope(text).await?;
    data.host
        .ok_or_else(|| "服务器未返回保存后的主机".to_string())
}

pub async fn delete_remote(server_url: &str, token: &str, id: &str) -> Result<(), String> {
    let url = format!("{}/api/v1/keeper/host/delete", base_url(server_url));
    let body = serde_json::json!({ "id": id });
    let resp = client()?
        .post(&url)
        .header("API-TOKEN", token)
        .json(&body)
        .send()
        .await
        .map_err(|e| format!("删除服务器主机失败: {e}"))?;
    let text = resp.text().await.map_err(|e| e.to_string())?;
    // delete returns an empty object as data
    unwrap_envelope::<serde_json::Value>(text).await?;
    Ok(())
}

pub async fn pull_tunnels(server_url: &str, token: &str) -> Result<Vec<SyncTunnel>, String> {
    let url = format!("{}/api/v1/keeper/tunnel/list", base_url(server_url));
    let resp = client()?
        .get(&url)
        .header("API-TOKEN", token)
        .send()
        .await
        .map_err(|e| format!("拉取隧道列表失败: {e}"))?;
    let text = resp.text().await.map_err(|e| e.to_string())?;
    let data: TunnelListData = unwrap_envelope(text).await?;
    Ok(data.tunnels)
}

pub async fn push_tunnel(
    server_url: &str,
    token: &str,
    tunnel: &SyncTunnel,
) -> Result<SyncTunnel, String> {
    let url = format!("{}/api/v1/keeper/tunnel/save", base_url(server_url));
    let body = serde_json::json!({ "tunnel": tunnel });
    let resp = client()?
        .post(&url)
        .header("API-TOKEN", token)
        .json(&body)
        .send()
        .await
        .map_err(|e| format!("保存隧道到服务器失败: {e}"))?;
    let text = resp.text().await.map_err(|e| e.to_string())?;
    let data: SaveTunnelData = unwrap_envelope(text).await?;
    data.tunnel
        .ok_or_else(|| "服务器未返回保存后的隧道".to_string())
}

pub async fn delete_remote_tunnel(server_url: &str, token: &str, id: &str) -> Result<(), String> {
    let url = format!("{}/api/v1/keeper/tunnel/delete", base_url(server_url));
    let body = serde_json::json!({ "id": id });
    let resp = client()?
        .post(&url)
        .header("API-TOKEN", token)
        .json(&body)
        .send()
        .await
        .map_err(|e| format!("删除服务器隧道失败: {e}"))?;
    let text = resp.text().await.map_err(|e| e.to_string())?;
    unwrap_envelope::<serde_json::Value>(text).await?;
    Ok(())
}

/// Convert a local host into the server representation, reading the private key
/// file for certificate auth so it can be synced too.
pub fn host_to_sync(store: &Store, data_dir: &Path, host: &Host) -> Result<SyncHost, String> {
    let (auth_method, password, private_key, public_key) = match &host.auth {
        Auth::Password { password } => ("password".to_string(), Some(password.clone()), None, None),
        Auth::Certificate { certificate_id } => {
            let cert = store.get_certificate(certificate_id)?;
            let key_path = crate::resolve_key_path(data_dir, &cert.private_key_path);
            let private = std::fs::read_to_string(&key_path)
                .map_err(|e| format!("读取私钥失败 {}: {e}", key_path.display()))?;
            (
                "certificate".to_string(),
                None,
                Some(private),
                Some(cert.public_key),
            )
        }
    };

    Ok(SyncHost {
        id: host.remote_id.clone(),
        name: host.name.clone(),
        hostname: host.hostname.clone(),
        port: host.port,
        update_port: host.update_port_or_default(),
        update_role: host.update_role.clone(),
        username: host.username.clone(),
        auth_method,
        password,
        private_key,
        public_key,
        inject_remote_port: host.inject_remote_port_or_default(),
        catalog: if host.catalog.trim().is_empty() {
            None
        } else {
            Some(host.catalog.clone())
        },
        is_public: if host.is_public { 1 } else { 0 },
        mine: false,
    })
}

/// Convert a server host into a local host, importing the certificate private
/// key if the host uses certificate auth.
pub fn sync_to_host(store: &Store, keys_dir: &Path, s: &SyncHost) -> Result<Host, String> {
    let auth = if s.auth_method == "certificate" {
        let cert = import_certificate(
            store,
            keys_dir,
            s.public_key.clone().unwrap_or_default(),
            s.private_key.clone().unwrap_or_default(),
        )?;
        Auth::Certificate {
            certificate_id: cert.id,
        }
    } else {
        Auth::Password {
            password: s.password.clone().unwrap_or_default(),
        }
    };

    Ok(Host {
        id: Uuid::new_v4().to_string(),
        name: s.name.clone(),
        hostname: s.hostname.clone(),
        port: if s.port == 0 { 22 } else { s.port },
        update_port: if s.update_port == 0 {
            5400
        } else {
            s.update_port
        },
        update_role: if s.update_role.trim().is_empty() {
            "standalone".into()
        } else {
            s.update_role.clone()
        },
        username: s.username.clone(),
        inject_remote_port: if s.inject_remote_port == 0 {
            7890
        } else {
            s.inject_remote_port
        },
        auth,
        catalog: s.catalog.clone().unwrap_or_default(),
        remote_id: s.id.clone(),
        is_public: s.is_public != 0,
        owned: s.mine,
    })
}

pub fn tunnel_to_sync(
    store: &Store,
    data_dir: &Path,
    tunnel: &Tunnel,
) -> Result<SyncTunnel, String> {
    let (auth_method, password, private_key, public_key) = match &tunnel.auth {
        Auth::Password { password } => ("password".to_string(), Some(password.clone()), None, None),
        Auth::Certificate { certificate_id } => {
            let cert = store.get_certificate(certificate_id)?;
            let key_path = crate::resolve_key_path(data_dir, &cert.private_key_path);
            let private = std::fs::read_to_string(&key_path)
                .map_err(|e| format!("读取私钥失败 {}: {e}", key_path.display()))?;
            (
                "certificate".to_string(),
                None,
                Some(private),
                Some(cert.public_key),
            )
        }
    };
    Ok(SyncTunnel {
        id: tunnel.remote_id.clone(),
        user_id: tunnel.user_id,
        name: tunnel.name.clone(),
        tunnel_type: tunnel.tunnel_type.clone(),
        websocket_url: tunnel.websocket_url.clone(),
        direction: tunnel.direction.clone(),
        local_host: tunnel.local_host.clone(),
        local_port: tunnel.local_port,
        remote_host: tunnel.remote_host.clone(),
        remote_port: tunnel.remote_port,
        ssh_host: tunnel.ssh_host.clone(),
        ssh_port: tunnel.ssh_port,
        username: tunnel.username.clone(),
        auth_method,
        password,
        private_key,
        public_key,
    })
}

pub fn sync_to_tunnel(store: &Store, keys_dir: &Path, s: &SyncTunnel) -> Result<Tunnel, String> {
    let auth = if s.auth_method == "certificate" {
        let cert = import_certificate(
            store,
            keys_dir,
            s.public_key.clone().unwrap_or_default(),
            s.private_key.clone().unwrap_or_default(),
        )?;
        Auth::Certificate {
            certificate_id: cert.id,
        }
    } else {
        Auth::Password {
            password: s.password.clone().unwrap_or_default(),
        }
    };
    Ok(Tunnel {
        id: Uuid::new_v4().to_string(),
        remote_id: s.id.clone(),
        user_id: s.user_id,
        name: s.name.clone(),
        tunnel_type: if s.tunnel_type.trim().is_empty() {
            "ssh".into()
        } else {
            s.tunnel_type.clone()
        },
        websocket_url: s.websocket_url.clone(),
        direction: if s.direction.trim().is_empty() {
            "local".into()
        } else {
            s.direction.clone()
        },
        local_host: if s.local_host.trim().is_empty() {
            "127.0.0.1".into()
        } else {
            s.local_host.clone()
        },
        local_port: s.local_port,
        remote_host: s.remote_host.clone(),
        remote_port: s.remote_port,
        ssh_host: s.ssh_host.clone(),
        ssh_port: if s.ssh_port == 0 { 22 } else { s.ssh_port },
        username: s.username.clone(),
        auth,
    })
}

/// Import a synced certificate: reuse an existing one with the same public key,
/// otherwise write the key files and register a new certificate.
fn import_certificate(
    store: &Store,
    keys_dir: &Path,
    public_key: String,
    private_key: String,
) -> Result<Certificate, String> {
    let public_key = public_key.trim().to_string();
    if public_key.is_empty() || private_key.trim().is_empty() {
        return Err("服务器主机缺少证书私钥/公钥".into());
    }

    // Reuse a local certificate that already has this public key.
    for cert in store.list_certificates()? {
        if crate::certificate_sync::identity(&cert.public_key).ok()
            == crate::certificate_sync::identity(&public_key).ok()
            && crate::certificate_sync::identity(&public_key).is_ok()
        {
            return Ok(cert);
        }
    }

    let id = Uuid::new_v4().to_string();
    let private_path = keys_dir.join(&id);
    std::fs::create_dir_all(keys_dir).map_err(|e| e.to_string())?;
    std::fs::write(&private_path, private_key.trim_end())
        .map_err(|e| format!("写入私钥失败: {e}"))?;
    let public_path = private_path.with_extension("pub");
    std::fs::write(&public_path, public_key.trim_end())
        .map_err(|e| format!("写入公钥失败: {e}"))?;

    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(&private_path, std::fs::Permissions::from_mode(0o600));
    }

    let cert = Certificate {
        id,
        name: "Synced Key".to_string(),
        private_key_path: private_path.to_string_lossy().into_owned(),
        public_key,
    };
    store.add_certificate(&cert)?;
    Ok(cert)
}

#[cfg(test)]
mod tests {
    use super::{LoginData, SyncHost};

    #[test]
    fn old_remote_host_with_null_update_port_uses_default() {
        let host: SyncHost = serde_json::from_str(
            r#"{"id":"h1","name":"host","hostname":"10.0.0.1","updatePort":null}"#,
        )
        .unwrap();
        assert_eq!(host.update_port, 0);
    }

    #[test]
    fn old_remote_host_with_null_scalar_fields_uses_defaults() {
        let host: SyncHost = serde_json::from_str(
            r#"{
                "id": null,
                "name": null,
                "hostname": null,
                "port": null,
                "updateRole": null,
                "username": null,
                "authMethod": null,
                "injectRemotePort": null,
                "isPublic": null,
                "mine": null
            }"#,
        )
        .unwrap();

        assert_eq!(host.id, "");
        assert_eq!(host.name, "");
        assert_eq!(host.hostname, "");
        assert_eq!(host.port, 0);
        assert_eq!(host.update_role, "");
        assert_eq!(host.username, "");
        assert_eq!(host.auth_method, "");
        assert_eq!(host.inject_remote_port, 0);
        assert_eq!(host.is_public, 0);
        assert!(!host.mine);
    }

    #[test]
    fn server_url_validation_preserves_context_and_rejects_credentials() {
        assert_eq!(super::normalize_server_url(" http://localhost:8080/ib/ ").unwrap(),"http://localhost:8080/ib");
        for value in ["ftp://localhost","https://user:secret@localhost","http://localhost/?key=x","http://localhost/#x",""]{assert!(super::normalize_server_url(value).is_err());}
    }
    #[test]
    fn login_data_with_null_names_uses_defaults() {
        let data: LoginData = serde_json::from_str(
            r#"{"token":"token","userName":null,"nickName":null,"userId":null}"#,
        )
        .unwrap();

        assert_eq!(data.token, "token");
        assert_eq!(data.user_name, "");
        assert_eq!(data.nick_name, "");
        assert_eq!(data.user_id, 0);
    }
}

/// An independent certificate catalog, scoped by the authenticated server account.
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncCertificate {
    #[serde(default)]
    pub id: String,
    pub name: String,
    pub public_key: String,
    pub private_key: String,
}
#[derive(Deserialize)]
struct CertificateListData {
    certificates: Vec<SyncCertificate>,
}
#[derive(Deserialize)]
struct SaveCertificateData {
    certificate: SyncCertificate,
}
pub async fn pull_certificates(url: &str, token: &str) -> Result<Vec<SyncCertificate>, String> {
    let response = client()?
        .get(format!("{}/api/v1/keeper/certificate/list", base_url(url)))
        .header("API-TOKEN", token)
        .send()
        .await
        .map_err(|_| "无法连接证书同步服务器".to_string())?;
    if !response.status().is_success() {
        return Err(format!(
            "证书接口 HTTP {}，请确认服务器已安装证书同步接口",
            response.status()
        ));
    }
    Ok(unwrap_envelope::<CertificateListData>(
        response.text().await.map_err(|_| "无法读取证书同步响应")?,
    )
    .await?
    .certificates)
}
pub async fn push_certificate(
    url: &str,
    token: &str,
    certificate: &SyncCertificate,
) -> Result<SyncCertificate, String> {
    let response = client()?
        .post(format!("{}/api/v1/keeper/certificate/save", base_url(url)))
        .header("API-TOKEN", token)
        .json(&serde_json::json!({"certificate":certificate}))
        .send()
        .await
        .map_err(|_| "无法连接证书同步服务器".to_string())?;
    if !response.status().is_success() {
        return Err(format!("保存证书 HTTP {}", response.status()));
    }
    Ok(unwrap_envelope::<SaveCertificateData>(
        response.text().await.map_err(|_| "无法读取证书同步响应")?,
    )
    .await?
    .certificate)
}

#[cfg(test)]
mod cis_login_tests {
    use super::*;
    #[tokio::test]
    async fn cis_login_sends_captcha_and_accepts_real_response() {
        use axum::{routing::post,Router,Json};
        let app=Router::new().route("/ib/api/v1/keeper/login",post(|Json(args):Json<serde_json::Value>| async move {
            assert_eq!(args["userName"],"tester");assert_eq!(args["password"],"test-only-password");
            assert_eq!(args["code"],"1234");assert_eq!(args["uuid"],"captcha-id");
            Json(serde_json::json!({"success":true,"code":200,"data":{"token":"test-token","userName":"tester","nickName":"Tester","userId":12}}))
        }));
        let listener=tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();let address=listener.local_addr().unwrap();
        let task=tokio::spawn(async move{axum::serve(listener,app).await.unwrap();});
        let login=login_cis(&format!("http://{address}/ib"),"tester","test-only-password","1234","captcha-id").await.unwrap();
        assert_eq!(login.user_id,12);assert_eq!(login.token,"test-token");task.abort();
    }
}

/// Fetch the current user's configured avatar using the existing authenticated CIS API.
pub(crate) async fn current_profile(server: &str, token: &str) -> Result<serde_json::Value,String> {
    let response=client()?.post(format!("{}/api/v1/user/queryApiUserInfo",normalize_server_url(server)?))
        .header("API-TOKEN",token).json(&serde_json::json!({})).timeout(std::time::Duration::from_secs(5))
        .send().await.map_err(|e|e.to_string())?;
    let profile:serde_json::Value=unwrap_envelope(response.text().await.map_err(|e|e.to_string())?).await?;
    Ok(serde_json::json!({"avatar":profile["avatar"].as_str().unwrap_or(""),"nickname":profile["userInfo"]["nickName"].as_str().unwrap_or("")}))
}
