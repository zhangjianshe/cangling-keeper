//! Bounded lexical discovery over the response's already-authorized capabilities.
use crate::store::Store;
use rusqlite::params;
use serde_json::{Value,json};
use std::collections::BTreeSet;

pub(crate) const PROMPT:&str="\n[按需发现能力]\n当前仅提供与本轮输入优先匹配的技能索引及 MCP 工具定义，未展示不代表能力不存在。需要的能力未出现、关键词匹配不足或任务进入新阶段时，先调用 search_capabilities，用任务名称、领域或服务名称检索；命中的 MCP 工具定义将在下一轮提供，技能仍须 load_skill 读取正文。可换中英文关键词继续检索，但无新条件时不重复相同搜索。发现工具不授予额外权限，也不表示操作已执行。\n";
pub(crate) fn definition()->Value{
    json!({"type":"function","function":{"name":"search_capabilities","description":"搜索本轮允许的 MCP 工具和技能，按名称/描述检索（支持中英文关键词）。自动加载最多6个命中MCP工具的参数定义供下一轮调用；返回最多8项技能索引，正文需load_skill。未命中可换领域/服务关键词；不连接新服务、不扩大权限、不执行业务操作。","parameters":{"type":"object","properties":{"query":{"type":"string","minLength":1,"maxLength":500},"kind":{"type":"string","enum":["all","tools","skills"]}},"required":["query"],"additionalProperties":false}}})
}
fn normalize(text:&str)->String{
    let mut t=text.to_lowercase();
    // Small bilingual vocabulary aids discovery, but is never an authorization rule.
    for (a,b) in [("哨兵"," sentinel "),("卫星"," satellite "),("影像"," imagery image "),("遥感"," remote sensing "),("下载"," download "),("检索"," search "),("搜索"," search "),("网页"," web page "),("统计"," statistics "),("平均"," mean average "),("行政区划"," region boundary "),("边界"," boundary "),("地球"," earth globe "),("分割"," segmentation sam "),("演示文稿"," ppt powerpoint "),("导出"," export ")] {
        if t.contains(a){t.push_str(b);}
    }
    t
}
fn terms(text:&str)->BTreeSet<String>{
    let normalized=normalize(text);let mut out=BTreeSet::new();
    for word in normalized.split(|c:char|!c.is_alphanumeric()){
        let chars:Vec<char>=word.chars().collect();
        if chars.iter().any(|c|('\u{3400}'..='\u{9fff}').contains(c)){
            for latin in word.split(|c:char|!c.is_ascii_alphanumeric()){if latin.len()>=2{out.insert(latin.to_string());}}
            for pair in chars.windows(2){out.insert(pair.iter().collect());}
        }else if chars.len()>=2{out.insert(word.to_string());}
    }
    out
}
fn score(query:&str,name:&str,description:&str)->usize{
    let q=terms(query);let n=terms(name);let d=terms(description);
    q.iter().map(|t|usize::from(n.contains(t))*4+usize::from(d.contains(t))).sum()
}
fn ranked(query:&str,items:&[Value],limit:usize,tools:bool)->Vec<Value>{
    let mut ranked:Vec<_>=items.iter().enumerate().filter_map(|(i,item)|{
        let entry=if tools{&item["function"]}else{item};
        let n=entry["name"].as_str().unwrap_or("");
        let weight=if query.trim().eq_ignore_ascii_case(n){10000}else{score(query,n,entry["description"].as_str().unwrap_or(""))};
        (weight>0).then_some((weight,i,item.clone()))
    }).collect();
    ranked.sort_by(|a,b|b.0.cmp(&a.0).then(a.1.cmp(&b.1)));
    ranked.into_iter().take(limit).map(|(_,_,v)|v).collect()
}
fn names(tools:&[Value])->Vec<String>{tools.iter().filter_map(|t|t["function"]["name"].as_str().map(str::to_owned)).collect()}
fn read(s:&Store,session:&str,response:&str)->Result<Value,String>{
    crate::agent_history::require_active(s,session)?;
    let raw:String=s.conn.query_row("SELECT model_metadata FROM agent_messages WHERE session_id=?1 AND id=?2 AND role='assistant'",params![session,response],|r|r.get(0)).map_err(|_|"当前回复不存在")?;
    serde_json::from_str(&raw).map_err(|_|"回复元数据无效".into())
}
pub(crate) fn initialize(s:&Store,session:&str,response:&str,query:&str,tools:&[Value],guidance:&Value)->Result<Value,String>{
    let _=read(s,session,response)?;
    let mcp:Vec<_>=tools.iter().filter(|t|t["function"]["name"].as_str().unwrap_or("").starts_with("mcp_")).cloned().collect();
    let bounded_query:String=query.chars().take(2000).collect();
    let loaded=names(&ranked(&bounded_query,&mcp,4,true));
    let state=json!({"version":1,"allowedTools":names(&mcp),"loadedTools":loaded});
    s.conn.execute("UPDATE agent_messages SET model_metadata=json_set(model_metadata,'$.capabilityDiscovery',json(?3)) WHERE session_id=?1 AND id=?2",params![session,response,state.to_string()]).map_err(|e|e.to_string())?;
    let mut selected=guidance.clone();
    selected["skills"]=json!(ranked(&bounded_query,guidance["skills"].as_array().map(Vec::as_slice).unwrap_or(&[]),8,false));
    selected["catalogTruncated"]=json!(selected["skills"].as_array().map(Vec::len)!=guidance["skills"].as_array().map(Vec::len)); // Full authorized index remains available through discovery.
    Ok(selected)
}
pub(crate) fn filter(metadata:&Value,tools:&mut Vec<Value>){
    if metadata["capabilityDiscovery"]["version"]!=1{return;}
    let loaded=metadata["capabilityDiscovery"]["loadedTools"].as_array();
    tools.retain(|t|{let n=&t["function"]["name"];!n.as_str().unwrap_or("").starts_with("mcp_") || loaded.is_some_and(|v|v.contains(n))});
}
/// Compare the same native tools with the old full MCP catalog, using UTF-8 bytes.
pub(crate) fn instrument(entry:&mut Value,sent:&[Value],available:&[Value]){
    if !sent.iter().any(|t|t["function"]["name"]=="search_capabilities"){return;}
    let mut baseline:Vec<_>=sent.iter().filter(|t|t["function"]["name"]!="search_capabilities" && !t["function"]["name"].as_str().unwrap_or("").starts_with("mcp_")).cloned().collect();
    let mcp:Vec<_>=available.iter().filter(|t|t["function"]["name"].as_str().unwrap_or("").starts_with("mcp_")).cloned().collect();
    entry["availableMcpToolCount"]=json!(mcp.len());
    entry["selectedMcpToolCount"]=json!(sent.iter().filter(|t|t["function"]["name"].as_str().unwrap_or("").starts_with("mcp_")).count());
    baseline.extend(mcp);
    entry["fullCatalogToolSchemaBytes"]=json!(json!(baseline).to_string().len());
    entry["discoveryComparison"]=json!("Same native tools; baseline replaces discovery with all authorized MCP schemas. UTF-8 bytes, not tokenizer tokens.");
}
pub(crate) fn search(s:&Store,session:&str,response:&str,args:&Value)->Result<Value,String>{
    let query=args["query"].as_str().filter(|v|!v.trim().is_empty() && v.chars().count()<=500).ok_or("搜索词须为1–500字符")?;
    let kind=args.get("kind").and_then(Value::as_str).unwrap_or("all");
    if !matches!(kind,"all"|"tools"|"skills") || args.as_object().is_none_or(|o|o.keys().any(|k|k!="query" && k!="kind")) || args.get("kind").is_some_and(|v|!v.is_string()){return Err("能力搜索参数无效".into());}
    let metadata=read(s,session,response)?;
    let allowed=metadata["capabilityDiscovery"]["allowedTools"].as_array().ok_or("本轮未初始化能力发现")?;
    let mut tools=crate::agent_mcp::definitions_for(s,session)?;
    tools.retain(|t|allowed.contains(&t["function"]["name"]));
    let hits=if kind=="skills"{vec![]}else{ranked(query,&tools,6,true)};
    let skills=if kind=="tools"{vec![]}else{ranked(query,metadata["skillBindings"].as_array().map(Vec::as_slice).unwrap_or(&[]),8,false)};
    let mut loaded=metadata["capabilityDiscovery"]["loadedTools"].as_array().cloned().unwrap_or_default();
    for name in names(&hits){let name=json!(name);if !loaded.contains(&name){loaded.push(name);}}
    if loaded.len()>32{return Err("本轮已加载32个MCP工具，请使用已发现的工具或开始新任务，避免工具上下文过大".into());}
    s.conn.execute("UPDATE agent_messages SET model_metadata=json_set(model_metadata,'$.capabilityDiscovery.loadedTools',json(?3)) WHERE session_id=?1 AND id=?2",params![session,response,json!(loaded).to_string()]).map_err(|e|e.to_string())?;
    let summaries:Vec<_>=hits.iter().map(|t|json!({"name":t["function"]["name"],"description":t["function"]["description"].as_str().unwrap_or("").chars().take(350).collect::<String>()})).collect();
    let skills:Vec<_>=skills.iter().map(|t|json!({"name":t["ref"].as_str().or_else(||t["name"].as_str()),"label":t["name"],"description":t["description"].as_str().unwrap_or("").chars().take(200).collect::<String>()})).collect();
    Ok(json!({"tools":summaries,"skills":skills,"loadedToolCount":loaded.len(),"executionPerformed":false,"permissionsChanged":false,"notice":"命中工具的完整参数定义在下一轮提供；技能正文使用load_skill。未命中不证明能力不存在，可换服务名称、领域或中英文关键词。"}))
}
#[cfg(test)]
mod tests{
    use super::*;
    #[test]fn discovery_respects_response_allowlist_account_and_project(){
        let s=Store{conn:rusqlite::Connection::open_in_memory().unwrap()};
        s.conn.execute_batch("CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT NOT NULL);
        CREATE TABLE agent_projects(id TEXT PRIMARY KEY,name TEXT,directory TEXT,created_at INTEGER);
        INSERT INTO agent_projects VALUES('p','One','/tmp/one',0),('q','Two','/tmp/two',0);
        CREATE TABLE agent_sessions(id TEXT PRIMARY KEY,title TEXT,updated_at INTEGER,project_id TEXT,pinned INTEGER,owner_key TEXT,archived_at INTEGER,deleted_at INTEGER);
        INSERT INTO agent_sessions VALUES('s','one',0,'p',0,'guest',0,0),('other','hidden',0,'p',0,'other',0,0);
        CREATE TABLE agent_messages(id TEXT,session_id TEXT,role TEXT,model_metadata TEXT);
        INSERT INTO agent_messages VALUES('r','s','assistant','{}');").unwrap();
        crate::agent_project_trash::initialize(&s).unwrap();crate::agent_mcp::initialize(&s).unwrap();
        let server=crate::agent_mcp::save(&s,&json!({"name":"Statistics","command":"fixture","args":[],"transport":"stdio","projectIds":["p"]})).unwrap()["servers"][0].clone();
        let defs=json!([{"name":"query_gdp","description":"GDP statistics","enabled":true,"inputSchema":{"type":"object"}},{"name":"other","description":"GDP unrelated","enabled":true,"inputSchema":{"type":"object"}}]);
        s.conn.execute("UPDATE agent_mcp_servers SET enabled=1,tools=?1 WHERE id=?2",params![defs.to_string(),server["id"].as_str().unwrap()]).unwrap();
        let all=crate::agent_mcp::definitions_for(&s,"s").unwrap();
        let bindings=json!([{"name":"Statistics skill","ref":"system:statistics","description":"GDP statistics"}]);
        s.conn.execute("UPDATE agent_messages SET model_metadata=?1",[json!({"skillBindings":bindings}).to_string()]).unwrap();
        let selected=initialize(&s,"s","r","irrelevant",&all[..1],&json!({"skills":bindings})).unwrap();
        assert!(selected["skills"].as_array().unwrap().is_empty());
        assert!(search(&s,"other","r",&json!({"query":"GDP"})).is_err());
        assert!(search(&s,"s","r",&json!({"query":"GDP","kind":7})).is_err());
        let result=search(&s,"s","r",&json!({"query":"GDP"})).unwrap();
        assert_eq!(result["tools"].as_array().unwrap().len(),1); // Not the second, unassociated tool.
        assert_eq!(result["skills"][0]["name"],"system:statistics");
        let raw:String=s.conn.query_row("SELECT model_metadata FROM agent_messages",[],|r|r.get(0)).unwrap();
        let mut sent=all.clone();filter(&serde_json::from_str::<Value>(&raw).unwrap(),&mut sent);assert_eq!(sent.len(),1);
        s.conn.execute("UPDATE agent_mcp_servers SET project_ids='[\"q\"]'",[]).unwrap();
        assert!(search(&s,"s","r",&json!({"query":"GDP"})).unwrap()["tools"].as_array().unwrap().is_empty());
    }
    #[test]fn bilingual_matching_and_bounded_selection(){
        let tools:Vec<_>=(0..20).map(|i|json!({"function":{"name":format!("mcp_{i}"),"description":"Sentinel imagery search download"}})).collect();
        assert_eq!(ranked("下载哨兵影像",&tools,4,true).len(),4);
        assert!(ranked("GDP统计",&tools,4,true).is_empty());
        assert!(ranked("unrelated",&tools,4,true).is_empty());
    }
    #[test]fn only_loaded_mcp_schemas_are_sent(){
        let mut tools=vec![json!({"function":{"name":"read_file"}}),json!({"function":{"name":"mcp_a"}}),json!({"function":{"name":"mcp_b"}})];
        filter(&json!({"capabilityDiscovery":{"version":1,"loadedTools":["mcp_b"]}}),&mut tools);
        assert_eq!(names(&tools),vec!["read_file","mcp_b"]);
    }
}
