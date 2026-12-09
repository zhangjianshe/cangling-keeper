//! Verified CIS public-data exports saved inside the owning session's project.
//! No upstream URL or login token is exposed to the model or the browser.
use crate::{AppState, store::Store};
use serde::Deserialize;
use serde_json::{Value, json};
use std::io::{Read, Write};

const MAX_BYTES: u64 = 4 * 1024 * 1024;
#[derive(Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct DownloadQuery {
    pub sha256: String,
    pub bytes: u64,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Export {
    id: String,
    sha256: String,
    bytes: u64,
    download_path: String,
}
fn export_id(id: &str) -> Result<(), String> {
    if uuid::Uuid::parse_str(id).is_ok_and(|v| v.to_string() == id) {
        Ok(())
    } else {
        Err("导出文件ID无效".into())
    }
}
fn validate(query: &DownloadQuery) -> Result<(), String> {
    if query.bytes == 0
        || query.bytes > MAX_BYTES
        || query.sha256.len() != 64
        || !query
            .sha256
            .bytes()
            .all(|c| c.is_ascii_digit() || (b'a'..=b'f').contains(&c))
    {
        return Err("导出文件校验信息无效".into());
    }
    Ok(())
}
fn parse(value: &Value) -> Result<(Export, Value), String> {
    let data: Value = serde_json::from_str(value["output"].as_str().ok_or("导出结果缺少文件信息")?)
        .map_err(|_| "导出结果不是有效JSON")?;
    let file: Export = serde_json::from_value(data.clone()).map_err(|_| "导出结果缺少校验信息")?;
    export_id(&file.id)?;
    validate(&DownloadQuery {
        sha256: file.sha256.clone(),
        bytes: file.bytes,
    })?;
    if file.download_path != format!("api/v1/public-data/exports/{}", file.id) {
        return Err("导出下载地址不属于CIS公开数据接口".into());
    }
    Ok((file, data))
}
fn relative(session: &str, id: &str) -> Result<String, String> {
    export_id(id)?;
    if session.is_empty()
        || session.len() > 80
        || !session
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
    {
        return Err("导出会话ID无效".into());
    }
    Ok(format!("resources/data/public-data/{session}/{id}.csv"))
}
fn root(store: &Store, session: &str) -> Result<cap_std::fs::Dir, String> {
    crate::agent_history::require_active(store, session)?;
    let path:String=store.conn.query_row("SELECT p.directory FROM agent_projects p JOIN agent_sessions s ON s.project_id=p.id WHERE s.id=?1",[session],|r|r.get(0)).map_err(|_|"导出项目不存在")?;
    cap_std::fs::Dir::open_ambient_dir(path, cap_std::ambient_authority())
        .map_err(|_| "无法访问导出项目目录".into())
}
fn check_bytes(bytes: &[u8], query: &DownloadQuery) -> Result<(), String> {
    validate(query)?;
    if bytes.len() as u64 != query.bytes || crate::agent_actions::hash(bytes) != query.sha256 {
        return Err("导出文件大小或SHA256不一致".into());
    }
    Ok(())
}
fn read(root: &cap_std::fs::Dir, path: &str, query: &DownloadQuery) -> Result<Vec<u8>, String> {
    let file = root.open(path).map_err(|_| "导出文件不存在")?;
    if file.metadata().map_err(|_| "无法读取导出信息")?.len() > MAX_BYTES {
        return Err("导出文件过大".into());
    }
    let mut bytes = Vec::new();
    file.take(MAX_BYTES + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| "读取导出文件失败")?;
    check_bytes(&bytes, query)?;
    Ok(bytes)
}
fn save(
    store: &Store,
    session: &str,
    id: &str,
    bytes: &[u8],
    query: &DownloadQuery,
) -> Result<String, String> {
    check_bytes(bytes, query)?;
    let root = root(store, session)?;
    let path = relative(session, id)?;
    root.create_dir_all(format!("resources/data/public-data/{session}"))
        .map_err(|_| "创建导出目录失败")?;
    let mut options = cap_std::fs::OpenOptions::new();
    options.write(true).create_new(true);
    match root.open_with(&path, &options) {
        Ok(mut file) => {
            if file.write_all(bytes).and_then(|_| file.sync_all()).is_err() {
                drop(file);
                let _ = root.remove_file(&path);
                return Err("保存导出文件失败".into());
            }
        }
        Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {
            read(&root, &path, query)?;
        }
        Err(_) => return Err("无法创建导出文件；原文件未覆盖".into()),
    }
    Ok(path)
}
pub(crate) fn saved(
    store: &Store,
    session: &str,
    id: &str,
    query: &DownloadQuery,
) -> Result<Vec<u8>, String> {
    validate(query)?;
    let root = root(store, session)?;
    read(&root, &relative(session, id)?, query)
}

/// Invoked only after an authenticated, successful export_data call and scope recheck.
pub(crate) async fn materialize(
    core: &AppState,
    session: &str,
    value: &mut Value,
) -> Result<(), String> {
    let (file, mut data) = parse(value)?;
    let query = DownloadQuery {
        sha256: file.sha256.clone(),
        bytes: file.bytes,
    };
    let identity = {
        let store = core.store.lock().map_err(|e| e.to_string())?;
        root(&store, session)?;
        crate::cis_models::credentials(&store)?
    };
    let result = async {
        let response = crate::cis_models::client()?
            .get(format!(
                "{}/api/v1/public-data/exports/{}",
                identity.1, file.id
            ))
            .header("API-TOKEN", &identity.2)
            .send()
            .await
            .map_err(|_| "无法下载CIS导出文件")?;
        if !response.status().is_success() {
            return Err("CIS导出下载失败或登录已过期".to_owned());
        }
        if !response
            .headers()
            .get(reqwest::header::CONTENT_TYPE)
            .and_then(|v| v.to_str().ok())
            .is_some_and(|s| s.to_ascii_lowercase().starts_with("text/csv"))
        {
            return Err("CIS未返回CSV文件".into());
        }
        if response.content_length().is_some_and(|n| n > MAX_BYTES) {
            return Err("CIS导出文件超过4MiB".into());
        }
        let mut response = response;
        let mut bytes = Vec::new();
        while let Some(chunk) = response.chunk().await.map_err(|_| "读取CIS导出文件失败")? {
            if bytes.len() + chunk.len() > MAX_BYTES as usize {
                return Err("CIS导出文件超过4MiB".into());
            }
            bytes.extend_from_slice(&chunk);
        }
        check_bytes(&bytes, &query)?;
        let store = core.store.lock().map_err(|e| e.to_string())?;
        if crate::cis_models::credentials(&store)? != identity {
            return Err("账号已切换，未保存导出文件".into());
        }
        save(&store, session, &file.id, &bytes, &query)
    }
    .await;
    // A remote export may already exist even when download fails. Never replay export_data.
    match result {
        Ok(path) => {
            data["fileName"] = json!(format!("public-data-{}.csv", file.id));
            data["downloadPath"] = json!(format!(
                "/api/cis/public-data/exports/{session}/{}?sha256={}&bytes={}",
                file.id, file.sha256, file.bytes
            ));
            data["localPath"] = json!(path);
            data["downloadVerified"] = json!(true);
            data["downloadNote"] = json!(
                "Keeper已使用当前登录身份下载并核对字节数和SHA256。CSV已保存到项目中；请原样使用downloadPath作为同源下载链接，无需拼接CIS域名。"
            );
        }
        Err(error) => {
            data["downloadPath"] = Value::Null;
            data["downloadVerified"] = json!(false);
            data["downloadError"] = json!(error);
            data["downloadNote"] = json!(
                "CIS已生成导出，但Keeper未完成下载校验；不要声称文件已下载，也不要自动重复导出。"
            );
        }
    }
    value["output"] = json!(serde_json::to_string(&data).map_err(|_| "序列化导出凭据失败")?);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use rusqlite::params;
    struct Fixture {
        store: Store,
        path: std::path::PathBuf,
        session: String,
    }
    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.path);
        }
    }
    fn fixture() -> Fixture {
        let store = Store {
            conn: rusqlite::Connection::open_in_memory().unwrap(),
        };
        store.conn.execute_batch("CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT NOT NULL); CREATE TABLE agent_projects(id TEXT PRIMARY KEY,directory TEXT); CREATE TABLE agent_sessions(id TEXT PRIMARY KEY,title TEXT,updated_at INTEGER,project_id TEXT,pinned INTEGER,owner_key TEXT,archived_at INTEGER DEFAULT 0,deleted_at INTEGER DEFAULT 0); CREATE TABLE agent_project_trash(project_id TEXT);").unwrap();
        store
            .set_setting(
                crate::sync::SETTING_SERVER_URL,
                "https://train.cangling.cn/ib",
            )
            .unwrap();
        store
            .set_setting(crate::sync::SETTING_TOKEN, "private-cis-token")
            .unwrap();
        store
            .set_setting(crate::sync::SETTING_USER_ID, "1")
            .unwrap();
        let owner = crate::agent_account::owner(&store).unwrap();
        let path =
            std::env::temp_dir().join(format!("keeper-export-test-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir(&path).unwrap();
        store
            .conn
            .execute(
                "INSERT INTO agent_projects VALUES ('project',?1)",
                [path.to_str().unwrap()],
            )
            .unwrap();
        let session = uuid::Uuid::new_v4().to_string();
        store.conn.execute("INSERT INTO agent_sessions(id,title,updated_at,project_id,pinned,owner_key) VALUES (?1,'fixture',0,'project',0,?2)",params![session,owner]).unwrap();
        Fixture {
            store,
            path,
            session,
        }
    }
    fn query(bytes: &[u8]) -> DownloadQuery {
        DownloadQuery {
            bytes: bytes.len() as u64,
            sha256: crate::agent_actions::hash(bytes),
        }
    }
    #[test]
    fn metadata_rejects_external_addresses_and_unbounded_or_forged_receipts() {
        let id = uuid::Uuid::new_v4().to_string();
        let bytes = b"year,value\n2025,1\n";
        let q = query(bytes);
        let receipt = json!({"id":id,"fileName":"../../outside.csv","downloadPath":format!("api/v1/public-data/exports/{id}"),"sha256":q.sha256,"bytes":q.bytes});
        assert!(parse(&json!({"output":receipt.to_string()})).is_ok());
        let mut bad = receipt.clone();
        for path in [
            "https://evil.example/steal",
            "../private",
            "api/v1/public-data/exports/other",
        ] {
            bad["downloadPath"] = json!(path);
            assert!(parse(&json!({"output":bad.to_string()})).is_err());
        }
        let mut bad = receipt.clone();
        bad["bytes"] = json!(MAX_BYTES + 1);
        assert!(parse(&json!({"output":bad.to_string()})).is_err());
        bad = receipt;
        bad["sha256"] = json!("bad");
        assert!(parse(&json!({"output":bad.to_string()})).is_err());
        assert!(relative("../escape", &id).is_err());
        assert!(relative("session", "../escape").is_err());
    }
    #[test]
    fn saved_csv_is_verified_and_existing_or_modified_files_are_never_overwritten() {
        let f = fixture();
        let id = uuid::Uuid::new_v4().to_string();
        let bytes = b"year,value\n2025,1\n";
        let q = query(bytes);
        let path = save(&f.store, &f.session, &id, bytes, &q).unwrap();
        assert_eq!(saved(&f.store, &f.session, &id, &q).unwrap(), bytes);
        assert_eq!(save(&f.store, &f.session, &id, bytes, &q).unwrap(), path);
        let different = b"year,value\n2025,9\n";
        assert!(save(&f.store, &f.session, &id, different, &query(different)).is_err());
        assert_eq!(std::fs::read(f.path.join(&path)).unwrap(), bytes);
        std::fs::write(f.path.join(path), different).unwrap();
        assert!(saved(&f.store, &f.session, &id, &q).is_err());
    }
    #[test]
    fn downloads_are_session_account_and_trash_scoped_even_for_shared_projects() {
        let f = fixture();
        let id = uuid::Uuid::new_v4().to_string();
        let bytes = b"year,value\n2025,1\n";
        let q = query(bytes);
        save(&f.store, &f.session, &id, bytes, &q).unwrap();
        f.store
            .conn
            .execute("INSERT INTO agent_project_trash VALUES ('project')", [])
            .unwrap();
        assert!(saved(&f.store, &f.session, &id, &q).is_err());
        f.store
            .conn
            .execute("DELETE FROM agent_project_trash", [])
            .unwrap();
        f.store
            .conn
            .execute("UPDATE agent_sessions SET archived_at=1", [])
            .unwrap();
        assert!(saved(&f.store, &f.session, &id, &q).is_err());
        f.store
            .conn
            .execute("UPDATE agent_sessions SET archived_at=0", [])
            .unwrap();
        f.store
            .set_setting(crate::sync::SETTING_USER_ID, "2")
            .unwrap();
        assert!(saved(&f.store, &f.session, &id, &q).is_err());
        let owner = crate::agent_account::owner(&f.store).unwrap();
        f.store.conn.execute("INSERT INTO agent_sessions(id,title,updated_at,project_id,pinned,owner_key) VALUES ('other','fixture',0,'project',0,?1)",[owner]).unwrap();
        assert!(saved(&f.store, "other", &id, &q).is_err());
    }
    #[cfg(unix)]
    #[test]
    fn export_directories_cannot_escape_through_symlinks() {
        let f = fixture();
        let outside =
            std::env::temp_dir().join(format!("keeper-export-outside-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir(&outside).unwrap();
        std::fs::create_dir(f.path.join("resources")).unwrap();
        std::os::unix::fs::symlink(&outside, f.path.join("resources/data")).unwrap();
        let bytes = b"year,value\n2025,1\n";
        assert!(
            save(
                &f.store,
                &f.session,
                &uuid::Uuid::new_v4().to_string(),
                bytes,
                &query(bytes)
            )
            .is_err()
        );
        assert_eq!(std::fs::read_dir(&outside).unwrap().count(), 0);
        std::fs::remove_dir(outside).unwrap();
    }
}
