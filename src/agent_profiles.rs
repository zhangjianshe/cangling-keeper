//! Account-owned, cross-project agent presets. Credentials remain in model/MCP stores.
use crate::store::Store;
use rusqlite::params;
use serde_json::{Value, json};
fn init(s: &Store) -> Result<(), String> {
    s.conn.execute_batch("CREATE TABLE IF NOT EXISTS agent_profiles(id TEXT PRIMARY KEY,owner TEXT NOT NULL,project_id TEXT NOT NULL,config TEXT NOT NULL);").map_err(|e|e.to_string())
}
fn project(s: &Store, session: &str) -> Result<String, String> {
    crate::agent_history::require_active(s, session)?;
    s.conn
        .query_row(
            "SELECT project_id FROM agent_sessions WHERE id=?1",
            [session],
            |r| r.get(0),
        )
        .map_err(|e| e.to_string())
}
fn idle(s: &Store, session: &str) -> Result<(), String> {
    if s.conn
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM agent_model_pending WHERE session_id=?1)",
            [session],
            |r| r.get::<_, bool>(0),
        )
        .map_err(|e| e.to_string())?
    {
        return Err("请等待当前回复结束后切换智能体".into());
    }
    Ok(())
}
pub(crate) fn list(s: &Store, session: &str) -> Result<Value, String> {
    init(s)?;
    crate::agent_mcp::migrate_profile_bindings(s)?;
    project(s, session)?;
    let owner = crate::agent_account::owner(s)?;
    let mut q = s
        .conn
        .prepare("SELECT config FROM agent_profiles WHERE owner=?1 ORDER BY rowid")
        .map_err(|e| e.to_string())?;
    let rows = q
        .query_map(params![owner], |r| r.get::<_, String>(0))
        .map_err(|e| e.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())?;
    let mut profiles=rows.into_iter().map(|r|serde_json::from_str::<Value>(&r).map_err(|e|e.to_string())).collect::<Result<Vec<_>,_>>()?;
    profiles.retain(|p|p["cisManaged"]!=true || p["cisAvailable"]==true);
    for p in &mut profiles {crate::agent_skill_library::normalize(p);crate::cis_agents::resolve_bindings(s,session,p)?;}
    Ok(json!(profiles))
}
pub(crate) fn selected(s: &Store, session: &str) -> Result<Value, String> {
    let id = s
        .get_setting(&format!("agent_profile:{session}"))?
        .unwrap_or_default();
    if id.is_empty() {
        return Ok(Value::Null);
    }
    let all = list(s, session)?;
    selected_from(&all, &id)
}
pub(crate) fn selected_from(all: &Value, id: &str) -> Result<Value, String> {
    if id.is_empty() { return Ok(Value::Null); }
    all.as_array()
        .unwrap()
        .iter()
        .find(|p| p["id"] == id)
        .cloned()
        .ok_or("已选智能体不存在，请重新选择".into())
}
fn strings(v: &Value) -> Result<Vec<String>, String> {
    let a = v
        .as_array()
        .filter(|a| a.len() <= 64)
        .ok_or("Skills / MCP 必须是最多64项的列表")?;
    let mut out = vec![];
    for x in a {
        let x = x
            .as_str()
            .filter(|x| !x.is_empty() && x.len() <= 200)
            .ok_or("无效的关联项")?;
        if !out.iter().any(|s| s == x) {
            out.push(x.to_string());
        }
    }
    Ok(out)
}
pub(crate) fn options(s: &Store, session: &str) -> Result<Value, String> {
    let project = project(s, session)?;
    let directory: String = s
        .conn
        .query_row(
            "SELECT directory FROM agent_projects WHERE id=?1",
            [project],
            |r| r.get(0),
        )
        .map_err(|e| e.to_string())?;
    let root = cap_std::fs::Dir::open_ambient_dir(directory, cap_std::ambient_authority())
        .map_err(|_| "无法读取项目目录")?;
    let guidance = crate::agent_skills::snapshot(
        &root,
        std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false)),
    )?;
    Ok(
        json!({"profiles":list(s,session)?,"selected":selected(s,session)?,"models":crate::model::config(s)?["servers"],"skills":crate::agent_skill_library::catalog(s,session,&guidance)?,"mcpTools":crate::agent_mcp::definitions_for(s,session)?}),
    )
}
// Icons are normalized by the client, then validated independently before storage.
pub(crate) fn validate_icon(value: &Value) -> Result<String, String> {
    use base64::{Engine as _, engine::general_purpose::STANDARD};
    if value.is_null() { return Ok(String::new()); }
    let icon = value.as_str().ok_or("图标必须为图片数据")?;
    if icon.is_empty() { return Ok(String::new()); }
    if icon.len() > 90_000 { return Err("图标不能超过64 KiB".into()); }
    let data = icon.strip_prefix("data:image/png;base64,").ok_or("图标须为 PNG 图片")?;
    let bytes = STANDARD.decode(data).map_err(|_| "图标数据无效")?;
    if bytes.len() > 65536 { return Err("图标不能超过64 KiB".into()); }
    let info = crate::agent_attachments::validate("icon.png", "image/png", &bytes)?;
    if info["width"].as_u64().unwrap_or(0) > 128 || info["height"].as_u64().unwrap_or(0) > 128 {
        return Err("图标尺寸不能超过128×128".into());
    }
    Ok(format!("data:image/png;base64,{}", STANDARD.encode(bytes)))
}
pub(crate) fn save(s: &Store, args: &Value) -> Result<Value, String> {
    let session = args["sessionId"].as_str().ok_or("缺少会话")?;
    let all = list(s, session)?;
    if all.as_array().unwrap().iter().any(|p|p["id"]==args["id"] && p["cisManaged"]==true){return Err("此智能体由CIS管理，请在CIS‘我的智能体’中编辑".into());}
    let owner = crate::agent_account::owner(s)?;
    let project = project(s, session)?;
    let supplied = args["id"].as_str().unwrap_or("");
    if !supplied.is_empty() && !all.as_array().unwrap().iter().any(|p| p["id"] == supplied) {
        return Err("智能体不存在或无权修改".into());
    }
    if supplied.is_empty() && all.as_array().unwrap().iter().filter(|p| p["cisManaged"] != true).count() >= 100 {
        return Err("每个账户最多100个智能体".into());
    }
    let name = args["name"].as_str().unwrap_or("").trim();
    if name.is_empty() || name.chars().count() > 80 || name.chars().any(char::is_control) {
        return Err("名称须为1–80字".into());
    }
    let prompt = args["systemPrompt"]
        .as_str()
        .ok_or("系统提示词必须为文本")?;
    if prompt.len() > 16384 {
        return Err("系统提示词不能超过16 KiB".into());
    }
    let model = args["modelId"].as_str().ok_or("请选择模型")?;
    let opts = options(s, session)?;
    if !opts["models"]
        .as_array()
        .unwrap()
        .iter()
        .any(|m| m["id"] == model && m["enabled"] == true && m["hasApiKey"] == true)
    {
        return Err("模型不可用，请重新选择".into());
    }
    let skills = strings(&args["skills"])?;
    let mcp = strings(&args["mcpTools"])?;
    let previous = all.as_array().unwrap().iter().find(|p| p["id"] == supplied);
    let icon = validate_icon(args.get("icon").or_else(|| previous.and_then(|p|p.get("icon"))).unwrap_or(&Value::Null))?;
    let mut normalized = json!({"projectId":project,"skills":skills});
    crate::agent_skill_library::normalize(&mut normalized);
    let skills = normalized["skills"].clone();
    for reference in skills.as_array().unwrap() {
        if let Some(entry) = opts["skills"]
            .as_array()
            .unwrap()
            .iter()
            .find(|e| e["ref"] == *reference)
        {
            if entry["scope"] == "agent" && entry["profileId"] != supplied {
                return Err("不能关联其他智能体的专属技能".into());
            }
        } else if !reference.as_str().is_some_and(|v| {
            v.starts_with("project:") && !v.starts_with(&format!("project:{project}:"))
        }) || !previous
            .is_some_and(|p| p["skills"].as_array().unwrap().contains(reference))
        {
            return Err("关联技能不存在或不适用于当前项目".into());
        }
    }
    if mcp.iter().any(|n| {
        !opts["mcpTools"]
            .as_array()
            .unwrap()
            .iter()
            .any(|x| x["function"]["name"] == *n)
    }) {
        return Err("MCP 工具不可用，请先连接并启用".into());
    }
    let id = if supplied.is_empty() {
        uuid::Uuid::new_v4().to_string()
    } else {
        supplied.into()
    };
    let value = json!({"id":id,"name":name,"icon":icon,"systemPrompt":prompt,"modelId":model,"skills":skills,"mcpTools":mcp,"scope":"account","projectId":project,"revision":uuid::Uuid::new_v4().to_string()});
    s.conn.execute("INSERT INTO agent_profiles(id,owner,project_id,config) VALUES (?1,?2,?3,?4) ON CONFLICT(id) DO UPDATE SET config=excluded.config",params![id,owner,project,value.to_string()]).map_err(|e|e.to_string())?;
    Ok(value)
}
pub(crate) fn choose(s: &Store, session: &str, id: &str) -> Result<(), String> {
    let all = list(s, session)?;
    idle(s, session)?;
    if !id.is_empty() && !all.as_array().unwrap().iter().any(|p| p["id"] == id) {
        return Err("智能体不存在或不属于当前账户".into());
    }
    s.set_setting(&format!("agent_profile:{session}"), id)
}
pub(crate) fn delete(s: &Store, session: &str, id: &str, detach_sessions: bool) -> Result<(), String> {
    let all = list(s, session)?;
    if !all.as_array().unwrap().iter().any(|p| p["id"] == id) {
        return Err("智能体不存在".into());
    }
    if all.as_array().unwrap().iter().any(|p|p["id"]==id && p["cisManaged"]==true){return Err("此智能体由CIS管理，请在CIS‘我的智能体’中删除".into());}
    let owner = crate::agent_account::owner(s)?;
    delete_owned(s,&owner,id,detach_sessions)
}
fn delete_owned(s:&Store,owner:&str,id:&str,detach:bool)->Result<(),String>{
    let tx=s.conn.unchecked_transaction().map_err(|e|e.to_string())?;
    let exists:bool=tx.query_row("SELECT EXISTS(SELECT 1 FROM agent_profiles WHERE id=?1 AND owner=?2)",params![id,owner],|r|r.get(0)).map_err(|e|e.to_string())?;
    if !exists{return Err("智能体不存在或不属于当前账户".into());}
    let linked="SELECT a.id FROM agent_sessions a JOIN settings k ON k.key='agent_profile:'||a.id AND k.value=?2 WHERE a.owner_key=?1";
    let used:bool=tx.query_row(&format!("SELECT EXISTS({linked})"),params![owner,id],|r|r.get(0)).map_err(|e|e.to_string())?;
    if used && !detach{return Err("智能体仍被会话使用，可选择将关联会话切换为通用助手后删除".into());}
    if used {
        let busy:bool=tx.query_row(&format!("SELECT EXISTS(SELECT 1 FROM agent_model_pending WHERE session_id IN ({linked})) OR EXISTS(SELECT 1 FROM agent_runs WHERE session_id IN ({linked}) AND status IN ('running','approved','pending_approval'))"),params![owner,id],|r|r.get(0)).map_err(|e|e.to_string())?;
        if busy{return Err("关联会话仍有任务运行或等待审批，请先完成或停止任务，再批量切换并删除；尚未修改任何会话。".into());}
        tx.execute(&format!("UPDATE settings SET value='' WHERE key IN (SELECT 'agent_profile:'||id FROM ({linked}))"),params![owner,id]).map_err(|e|e.to_string())?;
    }
    tx.execute("DELETE FROM agent_profiles WHERE id=?1 AND owner=?2",params![id,owner]).map_err(|e|e.to_string())?;
    tx.commit().map_err(|e|e.to_string())?;
    Ok(())
}
pub(crate) fn includes(profile: &Value, field: &str, name: &str) -> bool {
    profile.is_null()
        || profile[field]
            .as_array()
            .is_some_and(|a| a.iter().any(|v| v == name))
}
pub(crate) fn check_call(
    s: &Store,
    response: &str,
    name: &str,
    args: &Value,
) -> Result<(), String> {
    let raw: String = s
        .conn
        .query_row(
            "SELECT model_metadata FROM agent_messages WHERE id=?1",
            [response],
            |r| r.get(0),
        )
        .map_err(|e| e.to_string())?;
    let meta: Value = serde_json::from_str(&raw).map_err(|e| e.to_string())?;
    let p = &meta["agentProfile"];
    if name.starts_with("mcp_") && !includes(p, "mcpTools", name) {
        return Err("此 MCP 工具未关联到本轮智能体，未执行".into());
    }
    if name == "load_skill"
        && meta.get("skillBindings").is_none()
        && !includes(p, "skills", args["name"].as_str().unwrap_or(""))
    {
        return Err("此技能未关联到本轮智能体，未加载".into());
    }
    Ok(())
}

pub(crate) fn validate_snapshot(p: &Value) -> Result<(), String> {
    if p.is_null() {
        return Ok(());
    }
    if !p.is_object()
        || p["name"].as_str().is_none_or(|s| s.chars().count() > 80)
        || p["systemPrompt"].as_str().is_none_or(|s| s.len() > 16384)
        || p["modelId"].as_str().is_none()
    {
        return Err("智能体快照无效".into());
    }
    if p["cisManaged"]==true {if let Some(warning)=p["cisSyncWarning"].as_str(){return Err(warning.to_owned());}}
    validate_icon(&p["icon"])?;
    strings(&p["skills"])?;
    strings(&p["mcpTools"])?;
    Ok(())
}

#[cfg(test)]
mod deletion_tests {
    use super::*;
    fn fixture()->Store{
        let s=Store{conn:rusqlite::Connection::open_in_memory().unwrap()};
        s.conn.execute_batch("CREATE TABLE agent_profiles(id TEXT PRIMARY KEY,owner TEXT);
        CREATE TABLE agent_sessions(id TEXT PRIMARY KEY,owner_key TEXT);
        CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT);
        CREATE TABLE agent_model_pending(session_id TEXT);
        CREATE TABLE agent_runs(session_id TEXT,status TEXT);
        INSERT INTO agent_profiles VALUES('p','me');
        INSERT INTO agent_sessions VALUES('a','me'),('b','me'),('foreign','other');
        INSERT INTO settings VALUES('agent_profile:a','p'),('agent_profile:b','p'),('agent_profile:foreign','p'),('unrelated','keep');").unwrap();s
    }
    #[test]
    fn bulk_detach_is_explicit_and_owner_scoped(){
        let s=fixture();
        assert!(delete_owned(&s,"me","p",false).is_err());
        assert!(delete_owned(&s,"other","p",true).is_err());
        delete_owned(&s,"me","p",true).unwrap();
        assert_eq!(s.get_setting("agent_profile:a").unwrap().unwrap(),"");
        assert_eq!(s.get_setting("agent_profile:b").unwrap().unwrap(),"");
        assert_eq!(s.get_setting("agent_profile:foreign").unwrap().unwrap(),"p");
        assert_eq!(s.get_setting("unrelated").unwrap().unwrap(),"keep");
        assert_eq!(s.conn.query_row("SELECT count(*) FROM agent_profiles",[],|r|r.get::<_,i64>(0)).unwrap(),0);
        assert_eq!(s.conn.query_row("SELECT count(*) FROM agent_sessions",[],|r|r.get::<_,i64>(0)).unwrap(),3);
    }
    #[test]
    fn active_tasks_prevent_all_changes(){
        let s=fixture();
        s.conn.execute("INSERT INTO agent_model_pending VALUES('b')",[]).unwrap();
        assert!(delete_owned(&s,"me","p",true).is_err());
        assert_eq!(s.get_setting("agent_profile:a").unwrap().unwrap(),"p");
        s.conn.execute("DELETE FROM agent_model_pending",[]).unwrap();
        s.conn.execute("INSERT INTO agent_runs VALUES('a','pending_approval')",[]).unwrap();
        assert!(delete_owned(&s,"me","p",true).is_err());
        s.conn.execute("UPDATE agent_runs SET status='succeeded'",[]).unwrap();
        delete_owned(&s,"me","p",true).unwrap();
    }
}
