//! Built-in account-wide web search. Register once; preserve all later user choices.
use crate::{AppState, store::Store};
use rusqlite::params;
use serde_json::{Value, json};
pub(crate) fn setting(owner: &str) -> String {
    format!("search_mcp_default_v1:{owner}")
}
const DEFAULT_URL: &str = "https://mcp.exa.ai/mcp?tools=web_search_exa,web_fetch_exa";
fn configured_endpoint(value: Option<&str>) -> Result<Option<String>, String> {
    let url = value.unwrap_or(DEFAULT_URL).trim();
    if url.is_empty() { return Ok(None); }
    crate::agent_mcp_http::validate_url(url)?;
    Ok(Some(url.to_owned()))
}
fn endpoint() -> Result<Option<String>, String> {
    configured_endpoint(std::env::var("KEEPER_SEARCH_MCP_URL").ok().as_deref())
}
fn select_tools(mut tools: Vec<Value>) -> Result<Vec<Value>, String> {
    for name in ["web_search_exa", "web_fetch_exa"] {
        if !tools.iter().any(|t| t["name"] == name && t.get("kind").is_none()) {
            return Err(format!("内置搜索 MCP 未提供 {name}，请检查服务地址或重新发现工具"));
        }
    }
    for tool in &mut tools {
        tool["enabled"] = json!(tool.get("kind").is_none() && matches!(tool["name"].as_str(), Some("web_search_exa" | "web_fetch_exa")));
    }
    Ok(tools)
}
fn prepare(store: &Store, url: &str) -> Result<Option<(String, Value)>, String> {
    let owner = crate::agent_account::owner(store)?;
    let key = setting(&owner);
    if store.get_setting(&key)?.is_none() {
        let tx = store
            .conn
            .unchecked_transaction()
            .map_err(|e| e.to_string())?;
        let existing = crate::agent_mcp::list(store)?
            .as_array()
            .unwrap()
            .iter()
            .find(|s| s["command"] == url && s["transport"] == "http")
            .cloned();
        let (id, pending) = if let Some(server) = existing {
            (server["id"].as_str().unwrap().to_owned(), false)
        } else {
            let id = uuid::Uuid::new_v4().simple().to_string();
            store.conn.execute("INSERT INTO agent_mcp_servers(id,owner_key,name,command,args,enabled,tools,transport) VALUES(?1,?2,'网页搜索 · Exa',?3,'[]',0,'[]','http')",params![id,owner,url]).map_err(|e|e.to_string())?;
            (id, true)
        };
        store.set_setting(
            &key,
            &json!({"id":id,"url":url,"pending":pending,"attemptedAt":0}).to_string(),
        )?;
        tx.commit().map_err(|e| e.to_string())?;
    }
    let mut marker: Value =
        serde_json::from_str(&store.get_setting(&key)?.unwrap()).map_err(|e| e.to_string())?;
    let now = chrono::Utc::now().timestamp();
    if marker["pending"] != true || now - marker["attemptedAt"].as_i64().unwrap_or(0) < 60 {
        return Ok(None);
    }
    let server = crate::agent_mcp::list(store)?
        .as_array()
        .unwrap()
        .iter()
        .find(|s| {
            s["id"] == marker["id"]
                && s["command"] == marker["url"]
                && s["enabled"] == false
                && s["tools"] == json!([])
        })
        .cloned();
    let Some(server) = server else {
        return Ok(None);
    };
    marker["attemptedAt"] = json!(now);
    store.set_setting(&key, &marker.to_string())?;
    Ok(Some((owner, server)))
}
/// Called before bootstrap/list; bounded discovery does not prevent opening Keeper when search is offline.
pub(crate) async fn ensure(core: &AppState) -> Result<(), String> {
    let Some(url) = endpoint()? else {
        return Ok(());
    };
    let candidate = {
        let store = core.store.lock().map_err(|e| e.to_string())?;
        prepare(&store, &url)?
    };
    let Some((owner, server)) = candidate else {
        return Ok(());
    };
    let discovered = tokio::time::timeout(
        std::time::Duration::from_secs(3),
        crate::agent_mcp::discover(&server),
    )
    .await
    .unwrap_or_else(|_| Err("默认网页搜索 MCP连接超时，可在模型工具设置中重新发现".into()));
    let store = core.store.lock().map_err(|e| e.to_string())?;
    finish(&store, &owner, &server, discovered)
}
fn finish(store: &Store, owner: &str, server: &Value, discovered: Result<Vec<Value>, String>) -> Result<(), String> {
    if crate::agent_account::owner(store)? != owner {
        return Ok(());
    }
    let key = setting(owner);
    let mut marker: Value = serde_json::from_str(&store.get_setting(&key)?.unwrap_or("{}".into()))
        .map_err(|e| e.to_string())?;
    if marker["pending"] != true
        || !crate::agent_mcp::list(store)?
            .as_array()
            .unwrap()
            .contains(server)
    {
        return Ok(());
    }
    let tx = store.conn.unchecked_transaction().map_err(|e| e.to_string())?;
    match discovered.and_then(select_tools) {
        Ok(tools) => {
            store
                .conn
                .execute(
                    "UPDATE agent_mcp_servers SET tools=?1,enabled=1 WHERE id=?2 AND owner_key=?3",
                    params![
                        json!(tools).to_string(),
                        server["id"].as_str().unwrap(),
                        owner
                    ],
                )
                .map_err(|e| e.to_string())?;
            marker["pending"] = json!(false);
            marker["error"] = Value::Null;
        }
        Err(e) => marker["error"] = json!(e),
    }
    store.set_setting(&key, &marker.to_string())?;
    tx.commit().map_err(|e| e.to_string())?;
    Ok(())
}
pub(crate) fn user_changed(store: &Store, id: &str) -> Result<(), String> {
    let key = setting(&crate::agent_account::owner(store)?);
    if let Some(raw) = store.get_setting(&key)? {
        let mut marker: Value = serde_json::from_str(&raw).map_err(|e| e.to_string())?;
        if marker["id"] == id {
            marker["pending"] = json!(false);
            marker["error"] = Value::Null;
            store.set_setting(&key, &marker.to_string())?;
        }
    }
    Ok(())
}
#[cfg(test)]
mod tests {
    use super::*;
    fn store() -> Store {
        let store = Store { conn: rusqlite::Connection::open_in_memory().unwrap() };
        store.conn.execute_batch("CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT NOT NULL)").unwrap();
        crate::agent_mcp::initialize(&store).unwrap();
        store
    }
    fn tools() -> Vec<Value> {
        ["web_search_exa", "web_fetch_exa", "agent_run"].iter().map(|name| json!({"name":name,"inputSchema":{"type":"object"}})).chain([json!({"name":"resources_list","kind":"resources/list","inputSchema":{"type":"object"}})]).collect()
    }
    fn marker(store: &Store, owner: &str) -> Value {
        serde_json::from_str(&store.get_setting(&setting(owner)).unwrap().unwrap()).unwrap()
    }
    #[test]
    fn fresh_default_applies_to_all_projects_and_only_enables_search_and_read() {
        let s = store();
        let (owner, candidate) = prepare(&s, DEFAULT_URL).unwrap().unwrap();
        assert_eq!(owner,"guest");
        assert!(candidate["projectIds"].is_null());
        assert_eq!(candidate["defaultServiceKind"],"search");
        assert!(prepare(&s, DEFAULT_URL).unwrap().is_none());
        finish(&s, &owner, &candidate, Ok(tools())).unwrap();
        let all = crate::agent_mcp::list(&s).unwrap();
        let server = &all[0];
        assert_eq!(all.as_array().unwrap().len(),1);
        assert_eq!(server["enabled"],true);
        let selected:Vec<_> = server["tools"].as_array().unwrap().iter().filter(|t|t["enabled"]==true).map(|t|t["name"].as_str().unwrap()).collect();
        assert_eq!(selected,vec!["web_search_exa","web_fetch_exa"]);
        assert!(prepare(&s, DEFAULT_URL).unwrap().is_none());
    }
    #[test]
    fn existing_configuration_and_project_scope_are_preserved() {
        let s = store();
        let id = crate::agent_mcp::save(&s,&json!({"name":"My Exa","transport":"http","command":DEFAULT_URL,"args":["x-api-key: fixture-only"],"enabled":false,"projectIds":null})).unwrap()["id"].as_str().unwrap().to_owned();
        s.conn.execute("UPDATE agent_mcp_servers SET project_ids='[\"private-project\"]' WHERE id=?1",[&id]).unwrap();
        assert!(prepare(&s,DEFAULT_URL).unwrap().is_none());
        let all=crate::agent_mcp::list(&s).unwrap();
        assert_eq!(all.as_array().unwrap().len(),1);
        let server=&all[0];
        assert_eq!(server["id"],id);
        assert_eq!(server["name"],"My Exa");
        assert_eq!(server["enabled"],false);
        assert_eq!(server["args"],json!(["x-api-key: fixture-only"]));
        assert_eq!(server["projectIds"],json!(["private-project"]));
    }
    #[test]
    fn edits_and_deletion_win_over_in_flight_discovery() {
        let s=store();
        let (owner,candidate)=prepare(&s,DEFAULT_URL).unwrap().unwrap();
        let id=candidate["id"].as_str().unwrap();
        crate::agent_mcp::save(&s,&json!({"id":id,"name":"Custom search","transport":"http","command":DEFAULT_URL,"args":[],"enabled":false})).unwrap();
        finish(&s,&owner,&candidate,Ok(tools())).unwrap();
        let all=crate::agent_mcp::list(&s).unwrap();
        assert_eq!(all[0]["enabled"],false);
        assert_eq!(all[0]["name"],"Custom search");
        crate::agent_mcp::delete(&s,id).unwrap();
        finish(&s,&owner,&candidate,Ok(tools())).unwrap();
        assert!(prepare(&s,DEFAULT_URL).unwrap().is_none());
        assert_eq!(crate::agent_mcp::list(&s).unwrap(),json!([]));
    }
    #[test]
    fn manual_tool_selection_cancels_pending_auto_configuration() {
        let s=store();
        let (owner,candidate)=prepare(&s,DEFAULT_URL).unwrap().unwrap();
        crate::agent_mcp::selection(&s,candidate["id"].as_str().unwrap(),&json!([])).unwrap();
        finish(&s,&owner,&candidate,Ok(tools())).unwrap();
        assert_eq!(crate::agent_mcp::list(&s).unwrap()[0]["enabled"],false);
        assert_eq!(marker(&s,&owner)["pending"],false);
    }
    #[test]
    fn offline_discovery_is_throttled_then_retry_succeeds() {
        let s=store();
        let (owner,candidate)=prepare(&s,DEFAULT_URL).unwrap().unwrap();
        finish(&s,&owner,&candidate,Err("fixture offline".into())).unwrap();
        let all=crate::agent_mcp::list(&s).unwrap();
        assert_eq!(all[0]["enabled"],false);
        assert_eq!(all[0]["discoveryError"],"fixture offline");
        assert!(prepare(&s,DEFAULT_URL).unwrap().is_none());
        let mut m=marker(&s,&owner);m["attemptedAt"]=json!(chrono::Utc::now().timestamp()-61);
        s.set_setting(&setting(&owner),&m.to_string()).unwrap();
        let (_,retry)=prepare(&s,DEFAULT_URL).unwrap().unwrap();
        finish(&s,&owner,&retry,Ok(tools())).unwrap();
        assert_eq!(crate::agent_mcp::list(&s).unwrap()[0]["enabled"],true);
        assert_eq!(marker(&s,&owner)["error"],Value::Null);
    }
    #[test]
    fn late_discovery_does_not_change_another_account() {
        let s=store();
        let (owner,candidate)=prepare(&s,DEFAULT_URL).unwrap().unwrap();
        for (k,v) in [("login_token","fixture"),("login_username","other"),("server_url","http://localhost")] {s.set_setting(k,v).unwrap();}
        finish(&s,&owner,&candidate,Ok(tools())).unwrap();
        assert_eq!(crate::agent_mcp::list(&s).unwrap(),json!([]));
        let (other,second)=prepare(&s,DEFAULT_URL).unwrap().unwrap();
        assert_ne!(other,owner);
        assert_ne!(second["id"],candidate["id"]);
        let enabled:bool=s.conn.query_row("SELECT enabled FROM agent_mcp_servers WHERE id=?1",[candidate["id"].as_str().unwrap()],|r|r.get(0)).unwrap();
        assert!(!enabled);
    }
    #[test]
    fn missing_required_reader_fails_closed() {
        let s=store();
        let (owner,candidate)=prepare(&s,DEFAULT_URL).unwrap().unwrap();
        finish(&s,&owner,&candidate,Ok(vec![tools()[0].clone()])).unwrap();
        assert_eq!(crate::agent_mcp::list(&s).unwrap()[0]["enabled"],false);
        assert!(marker(&s,&owner)["error"].as_str().unwrap().contains("web_fetch_exa"));
    }
    #[test]
    fn endpoint_can_be_disabled_or_overridden_without_insecure_remote_http() {
        assert_eq!(configured_endpoint(None).unwrap(),Some(DEFAULT_URL.into()));
        assert_eq!(configured_endpoint(Some("  ")).unwrap(),None);
        assert!(configured_endpoint(Some("http://example.com/mcp")).is_err());
        assert!(configured_endpoint(Some("http://127.0.0.1:1234/mcp")).is_ok());
        assert!(configured_endpoint(Some("https://example.com/mcp")).is_ok());
    }
}
