//! Account-owned mirrors of CIS public MCP definitions. Tokens exist only at launch.
use crate::{AppState, store::Store};
use rusqlite::params;
use serde_json::{Value, json};
use std::sync::Arc;
pub(crate) fn endpoint(base: &str, id: &str) -> Result<String, String> {
    if id.is_empty()
        || id.len() > 64
        || !id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
    {
        return Err("公共MCP标识无效".into());
    }
    let value = format!("{}/api/v1/keeper/mcps/{id}/mcp", base.trim_end_matches('/'));
    crate::agent_mcp_http::validate_url(&value)?;
    Ok(value)
}
fn local_id(owner: &str, id: &str) -> String {
    let hash = crate::agent_actions::hash(format!("cis-public-mcp:{owner}:{id}").as_bytes());
    hash[..32].to_owned()
}
fn sync_catalog(
    store: &Store,
    owner: &str,
    base: &str,
    items: &Value,
) -> Result<Vec<String>, String> {
    let entries = items
        .as_array()
        .filter(|a| a.len() <= 200)
        .ok_or("CIS MCP目录格式无效或超过200项")?;
    let mut parsed = Vec::new();
    let mut seen = std::collections::HashSet::new();
    for item in entries {
        let get = |key: &str, max: usize| {
            item[key]
                .as_str()
                .filter(|s| !s.is_empty() && s.len() <= max && !s.chars().any(char::is_control))
                .map(str::to_owned)
                .ok_or_else(|| format!("公共MCP字段无效：{key}"))
        };
        let remote = get("id", 64)?;
        if !seen.insert(remote.clone()) {
            return Err("公共MCP目录ID重复".into());
        }
        parsed.push((
            local_id(owner, &remote),
            remote.clone(),
            get("name", 360)?,
            item["description"]
                .as_str()
                .unwrap_or("")
                .chars()
                .take(1000)
                .collect::<String>(),
            get("revision", 80)?,
            endpoint(base, &remote)?,
            item["shared"].as_bool().unwrap_or(true),
        ));
    }
    let previous = crate::agent_mcp::list(store)?;
    let tx = store
        .conn
        .unchecked_transaction()
        .map_err(|e| e.to_string())?;
    let mut discover = Vec::new();
    let mut ids = std::collections::HashSet::new();
    for (id, remote, name, description, revision, url, shared) in parsed {
        ids.insert(id.clone());
        let old = previous.as_array().unwrap().iter().find(|s| s["id"] == id);
        let mut plugin = old.map(|s| s["plugin"].clone()).unwrap_or(json!({}));
        let changed = plugin["cisRevision"] != revision;
        plugin["cisManaged"] = json!(true);
        plugin["cisServiceId"] = json!(remote);
        plugin["cisRevision"] = json!(revision);
        plugin["cisShared"] = json!(shared);
        plugin["description"] = json!(description);
        plugin["catalogAvailable"] = json!(true);
        let enabled = plugin["cisLocalEnabled"].as_bool().unwrap_or(true);
        plugin["cisLocalEnabled"] = json!(enabled);
        store.conn.execute("INSERT INTO agent_mcp_servers(id,owner_key,name,command,args,enabled,tools,transport,plugin_manifest) VALUES (?1,?2,?3,?4,'[]',1,'[]','http',?5) ON CONFLICT(id) DO UPDATE SET name=excluded.name,command=excluded.command,enabled=?6,plugin_manifest=excluded.plugin_manifest WHERE owner_key=excluded.owner_key",params![id,owner,name,url,plugin.to_string(),enabled]).map_err(|e|e.to_string())?;
        if enabled
            && (changed || old.is_none_or(|s| s["tools"].as_array().is_none_or(Vec::is_empty)))
        {
            discover.push(id);
        }
    }
    for old in previous.as_array().unwrap().iter().filter(|s| {
        s["plugin"]["cisManaged"] == true && !ids.contains(s["id"].as_str().unwrap_or(""))
    }) {
        let mut plugin = old["plugin"].clone();
        plugin["catalogAvailable"] = json!(false);
        store.conn.execute("UPDATE agent_mcp_servers SET enabled=0,plugin_manifest=?1 WHERE id=?2 AND owner_key=?3",params![plugin.to_string(),old["id"].as_str().unwrap(),owner]).map_err(|e|e.to_string())?;
    }
    tx.commit().map_err(|e| e.to_string())?;
    Ok(discover)
}
pub(crate) async fn ensure(
    core: &Arc<AppState>,
    sink: Arc<dyn crate::EventSink>,
) -> Result<(), String> {
    let due = {
        let store = core.store.lock().map_err(|e| e.to_string())?;
        if crate::agent_account::owner(&store)? == "guest" {
            return Ok(());
        }
        let (owner, _, _) = crate::cis_models::credentials(&store)?;
        let key = format!("cis_mcp_checked:{owner}");
        let now = chrono::Utc::now().timestamp();
        let previous = store
            .get_setting(&key)?
            .and_then(|s| s.parse::<i64>().ok())
            .unwrap_or(0);
        if now - previous < 60 {
            false
        } else {
            store.set_setting(&key, &now.to_string())?;
            true
        }
    };
    if due {
        let core = core.clone();
        tokio::spawn(async move {
            match refresh(&core, false).await {
                Ok(()) => sink.emit_json("keeper-mcp-catalog", json!(true)),
                Err(error) => crate::log_error(&format!("公共MCP后台同步失败：{error}")),
            }
        });
    }
    Ok(())
}
pub(crate) async fn refresh(core: &Arc<AppState>, force: bool) -> Result<(), String> {
    let (owner, base, token) = {
        let store = core.store.lock().map_err(|e| e.to_string())?;
        crate::cis_models::credentials(&store)?
    };
    {
        let store = core.store.lock().map_err(|e| e.to_string())?;
        store.set_setting(
            &format!("cis_mcp_checked:{owner}"),
            &chrono::Utc::now().timestamp().to_string(),
        )?;
    }
    let response = crate::cis_models::client()?
        .get(format!("{base}/api/v1/keeper/mcps"))
        .header("API-TOKEN", &token)
        .send()
        .await
        .map_err(|_| "无法获取CIS公共MCP目录")?;
    if response.status() == reqwest::StatusCode::NOT_FOUND {
        return Ok(());
    }
    if !response.status().is_success() {
        return Err("CIS公共MCP目录不可用或登录已过期".into());
    }
    let mut response = response;
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| "读取公共MCP目录失败")? {
        if bytes.len() + chunk.len() > 1024 * 1024 {
            return Err("公共MCP目录过大".into());
        }
        bytes.extend_from_slice(&chunk);
    }
    let data: Value = serde_json::from_slice(&bytes).map_err(|_| "公共MCP目录格式错误")?;
    if data["success"] != true || data["code"] != 200 {
        return Err("获取CIS公共MCP目录失败".into());
    }
    let mut pending = {
        let store = core.store.lock().map_err(|e| e.to_string())?;
        if crate::cis_models::credentials(&store)? != (owner.clone(), base.clone(), token.clone()) {
            return Err("账号已切换，丢弃公共MCP目录".into());
        }
        let mut pending = sync_catalog(&store, &owner, &base, &data["data"]["items"])?;
        if force {
            for s in crate::agent_mcp::list(&store)?.as_array().unwrap() {
                if s["plugin"]["cisManaged"] == true
                    && s["enabled"] == true
                    && !pending.iter().any(|id| s["id"] == *id)
                {
                    pending.push(s["id"].as_str().unwrap().to_owned());
                }
            }
        }
        pending
    };
    // Discovery is bounded; an unavailable upstream never removes other configured servers.
    pending.truncate(200);
    for id in pending {
        let (server, launch) = {
            let store = core.store.lock().map_err(|e| e.to_string())?;
            if crate::agent_account::owner(&store)? != owner {
                return Ok(());
            }
            let server = crate::agent_mcp::list(&store)?
                .as_array()
                .unwrap()
                .iter()
                .find(|s| s["id"] == id)
                .cloned()
                .ok_or("公共MCP服务已变化")?;
            let launch = crate::agent_mcp::launch_config(&store, &server)?;
            (server, launch)
        };
        let result = tokio::time::timeout(
            std::time::Duration::from_secs(8),
            crate::agent_mcp::discover(&launch),
        )
        .await
        .unwrap_or_else(|_| Err("公共MCP发现超时".into()));
        let store = core.store.lock().map_err(|e| e.to_string())?;
        if crate::cis_models::credentials(&store)? != (owner.clone(), base.clone(), token.clone()) {
            return Ok(());
        }
        let current = crate::agent_mcp::list(&store)?
            .as_array()
            .unwrap()
            .iter()
            .find(|s| s["id"] == id)
            .cloned();
        if current.as_ref() != Some(&server) {
            continue;
        }
        let mut plugin = server["plugin"].clone();
        plugin["discoveryFailed"] = json!(result.is_err());
        store
            .conn
            .execute(
                "UPDATE agent_mcp_servers SET plugin_manifest=?1 WHERE id=?2 AND owner_key=?3",
                params![plugin.to_string(), id, owner],
            )
            .map_err(|e| e.to_string())?;
        match result {
            Ok(tools) => {
                let tools = crate::agent_mcp::merge_selection(&server, tools);
                store
                    .conn
                    .execute(
                        "UPDATE agent_mcp_servers SET tools=?1 WHERE id=?2 AND owner_key=?3",
                        params![json!(tools).to_string(), id, owner],
                    )
                    .map_err(|e| e.to_string())?;
            }
            Err(_) => {}
        }
    }
    Ok(())
}
pub(crate) fn user_enabled(store: &Store, id: &str, enabled: bool) -> Result<(), String> {
    let owner = crate::agent_account::owner(store)?;
    if let Some(server) = crate::agent_mcp::list(store)?
        .as_array()
        .unwrap()
        .iter()
        .find(|s| s["id"] == id && s["plugin"]["cisManaged"] == true)
    {
        let mut plugin = server["plugin"].clone();
        plugin["cisLocalEnabled"] = json!(enabled);
        store
            .conn
            .execute(
                "UPDATE agent_mcp_servers SET plugin_manifest=?1 WHERE id=?2 AND owner_key=?3",
                params![plugin.to_string(), id, owner],
            )
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn endpoints_cannot_escape_cis_origin_or_prefix() {
        assert_eq!(
            endpoint("https://cis.example/ib", "service-one").unwrap(),
            "https://cis.example/ib/api/v1/keeper/mcps/service-one/mcp"
        );
        for id in [
            "../escape",
            "x?token=bad",
            "https://other.invalid",
            "x/y",
            "",
        ] {
            assert!(endpoint("https://cis.example/ib", id).is_err());
        }
        assert_ne!(local_id("a", "one"), local_id("b", "one"));
    }
    fn store() -> Store {
        let store = Store {
            conn: rusqlite::Connection::open_in_memory().unwrap(),
        };
        store
            .conn
            .execute_batch("CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT NOT NULL);")
            .unwrap();
        crate::agent_mcp::initialize(&store).unwrap();
        store
            .set_setting(crate::sync::SETTING_SERVER_URL, "https://cis.example/ib")
            .unwrap();
        store
            .set_setting(crate::sync::SETTING_TOKEN, "private-user-token")
            .unwrap();
        store
            .set_setting(crate::sync::SETTING_USER_ID, "1")
            .unwrap();
        store
    }
    fn catalog(revision: &str) -> Value {
        json!([{"id":"shared","name":"Shared MCP","description":"Description","revision":revision,"url":"https://untrusted.example","headers":{"Authorization":"untrusted-secret"}}])
    }
    #[test]
    fn sync_preserves_tools_scopes_and_local_opt_out_without_persisting_credentials() {
        let store = store();
        let owner = crate::agent_account::owner(&store).unwrap();
        let ids = sync_catalog(&store, &owner, "https://cis.example/ib", &catalog("v1")).unwrap();
        let id = &ids[0];
        let tools = json!([{"name":"fixture","enabled":false,"inputSchema":{}}]);
        store
            .conn
            .execute(
                "UPDATE agent_mcp_servers SET tools=?1,project_ids='[\"p1\"]' WHERE id=?2",
                params![tools.to_string(), id],
            )
            .unwrap();
        assert!(
            sync_catalog(&store, &owner, "https://cis.example/ib", &catalog("v1"))
                .unwrap()
                .is_empty()
        );
        let server = crate::agent_mcp::list(&store).unwrap()[0].clone();
        assert_eq!(server["tools"], tools);
        assert!(!server.to_string().contains("untrusted-secret"));
        assert!(!server.to_string().contains("private-user-token"));
        assert_eq!(
            server["command"],
            "https://cis.example/ib/api/v1/keeper/mcps/shared/mcp"
        );
        let launch = crate::agent_mcp::launch_config(&store, &server).unwrap();
        assert_eq!(launch["_keeperCisToken"], "private-user-token");
        user_enabled(&store, id, false).unwrap();
        sync_catalog(&store, &owner, "https://cis.example/ib", &json!([])).unwrap();
        sync_catalog(&store, &owner, "https://cis.example/ib", &catalog("v2")).unwrap();
        let row = crate::agent_mcp::list(&store).unwrap()[0].clone();
        assert_eq!(row["enabled"], false);
        assert_eq!(row["tools"], tools);
        let scope: String = store
            .conn
            .query_row(
                "SELECT project_ids FROM agent_mcp_servers WHERE id=?1",
                [id],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(scope, "[\"p1\"]");
    }
    #[test]
    fn catalogs_are_account_isolated_and_invalid_catalog_is_atomic() {
        let store = store();
        let owner = crate::agent_account::owner(&store).unwrap();
        sync_catalog(&store, &owner, "https://cis.example/ib", &catalog("v1")).unwrap();
        let before = crate::agent_mcp::list(&store).unwrap();
        assert!(
            sync_catalog(
                &store,
                &owner,
                "https://cis.example/ib",
                &json!([catalog("v1")[0], catalog("v2")[0]])
            )
            .is_err()
        );
        assert_eq!(before, crate::agent_mcp::list(&store).unwrap());
        store
            .set_setting(crate::sync::SETTING_USER_ID, "2")
            .unwrap();
        assert_eq!(crate::agent_mcp::list(&store).unwrap(), json!([]));
        let other = crate::agent_account::owner(&store).unwrap();
        sync_catalog(&store, &other, "https://cis.example/ib", &catalog("v1")).unwrap();
        assert_ne!(
            before[0]["id"],
            crate::agent_mcp::list(&store).unwrap()[0]["id"]
        );
    }
    #[test]
    fn shared_and_personal_catalogs_fit_without_dropping_private_services() {
        let store=store();let owner=crate::agent_account::owner(&store).unwrap();
        let entries:Vec<Value>=(0..200).map(|i|json!({"id":format!("service-{i}"),"name":format!("MCP {i}"),"description":"fixture","revision":"v1","shared":i<100})).collect();
        assert_eq!(sync_catalog(&store,&owner,"https://cis.example/ib",&json!(entries)).unwrap().len(),200);
        let rows=crate::agent_mcp::list(&store).unwrap();assert_eq!(rows.as_array().unwrap().iter().filter(|s|s["plugin"]["cisShared"]==false).count(),100);
        let mut too_many=entries;too_many.push(json!({"id":"overflow"}));assert!(sync_catalog(&store,&owner,"https://cis.example/ib",&json!(too_many)).is_err());
        assert_eq!(crate::agent_mcp::list(&store).unwrap().as_array().unwrap().len(),200);
    }
}
