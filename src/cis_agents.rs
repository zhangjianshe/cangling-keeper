//! Account-isolated, read-only mirrors of typed CIS agent definitions.
use crate::{AppState,store::Store};
use rusqlite::params;
use serde_json::{Value,json};
use std::sync::Arc;
fn id(owner:&str,remote:&str)->String{crate::agent_actions::hash(format!("cis-agent:{owner}:{remote}").as_bytes())[..32].to_owned()}
fn field<'a>(item:&'a Value,key:&str,max:usize)->Result<&'a str,String>{item[key].as_str().filter(|s|s.len()<=max&&!s.contains('\0')).ok_or_else(||format!("CIS智能体字段无效：{key}"))}
fn definitions(items:&Value,owner:&str)->Result<Vec<Value>,String>{
 let rows=items.as_array().filter(|r|r.len()<=300).ok_or("CIS智能体目录无效或超过300项")?;let mut result=Vec::new();let mut seen=std::collections::HashSet::new();
 for row in rows {
  if row["enabled"]!=true{return Err("CIS同步目录包含未启用的智能体".into());}
  let remote=field(row,"id",64)?;if remote.is_empty()||!remote.chars().all(|c|c.is_ascii_alphanumeric()||c=='-'||c=='_')||!seen.insert(remote.to_owned()){return Err("CIS智能体ID无效或重复".into());}
  let name=field(row,"name",320)?;if name.trim().is_empty()||name.chars().count()>80{return Err("CIS智能体名称无效".into());}
  let prompt=field(row,"systemPrompt",16384)?;let revision=field(row,"revision",80)?;if revision.is_empty(){return Err("CIS智能体缺少版本".into());}
  let icon=crate::agent_profiles::validate_icon(row.get("icon").unwrap_or(&Value::Null))?;
  let model=row["modelId"].as_str().unwrap_or("");if model.len()>64||!model.chars().all(|c|c.is_ascii_alphanumeric()||c=='-'||c=='_'){return Err("CIS模型引用无效".into());}
  let skills=row["skills"].as_array().filter(|v|v.len()<=64).ok_or("CIS技能列表无效")?;let mut skill_refs=Vec::new();let mut bundles=Vec::new();let mut skill_keys=std::collections::HashSet::new();let local=id(owner,remote);
  for skill in skills {
   let reference=field(skill,"ref",80)?;if !skill_keys.insert(reference.to_owned()){return Err("CIS技能标识重复".into());}
   let content=field(skill,"content",65536)?;
   if content.is_empty(){if !crate::agent_skill_library::builtins().iter().any(|b|b["ref"]==reference){return Err("CIS内置技能引用无效".into());}skill_refs.push(reference.to_owned());}
   else {
    if !crate::agent_skills::valid_name(reference){return Err("CIS自定义技能标识无效".into());}
    let description=skill["description"].as_str().filter(|s|!s.trim().is_empty()).unwrap_or(reference);let description:String=description.chars().take(250).collect();
    let document=format!("---\nname: {}\ndescription: {}\n---\n{}",reference,serde_json::to_string(&description).map_err(|e|e.to_string())?,content);
    crate::agent_skills::validate_document(&document,reference)?;
    let skill_id=id(owner,&format!("{remote}:{reference}"));skill_refs.push(format!("agent:{skill_id}"));
    bundles.push(json!({"id":skill_id,"name":reference,"description":description,"files":{"SKILL.md":document}}));
   }
  }
  let bindings=row["mcps"].as_array().filter(|a|a.len()<=16).ok_or("CIS MCP关联列表无效")?;let mut services=std::collections::HashSet::new();
  for binding in bindings {let service=field(binding,"serviceId",64)?;if service.is_empty()||!service.chars().all(|c|c.is_ascii_alphanumeric()||c=='-'||c=='_')||!services.insert(service){return Err("CIS MCP服务引用无效或重复".into());}let tools=binding["tools"].as_array().filter(|a|a.len()<=64).ok_or("CIS工具列表无效")?;for tool in tools{if tool.as_str().is_none_or(|s|s.is_empty()||s.len()>128){return Err("CIS工具名无效".into());}}}
  result.push(json!({"id":local,"name":name,"icon":icon,"systemPrompt":prompt,"modelId":if model.is_empty(){String::new()}else{format!("cis-model:{owner}:{model}")},"skills":skill_refs,"mcpTools":[],"scope":"account","projectId":"","revision":revision,"cisManaged":true,"cisRemoteId":remote,"cisAvailable":true,"cisMcpBindings":bindings,"cisSkillBundles":bundles,"cisShared":row["shared"],"cisOwnerName":row["ownerName"]}));
 }
 Ok(result)
}
fn apply(s:&Store,owner:&str,items:&Value)->Result<(),String>{
 let parsed=definitions(items,owner)?;crate::agent_skill_library::init(s)?;
 s.conn.execute_batch("CREATE TABLE IF NOT EXISTS agent_profiles(id TEXT PRIMARY KEY,owner TEXT NOT NULL,project_id TEXT NOT NULL,config TEXT NOT NULL);").map_err(|e|e.to_string())?;
 let mut q=s.conn.prepare("SELECT id,config FROM agent_profiles WHERE owner=?1").map_err(|e|e.to_string())?;
 let previous=q.query_map([owner],|r|Ok((r.get::<_,String>(0)?,r.get::<_,String>(1)?))).map_err(|e|e.to_string())?.collect::<Result<Vec<_>,_>>().map_err(|e|e.to_string())?;
 let tx=s.conn.unchecked_transaction().map_err(|e|e.to_string())?;let mut ids=std::collections::HashSet::new();
 for mut profile in parsed {
  let key=profile["id"].as_str().unwrap().to_owned();ids.insert(key.clone());
  for skill in profile["cisSkillBundles"].as_array().unwrap(){let revision=crate::agent_actions::hash(skill["files"].to_string().as_bytes());
   s.conn.execute("INSERT OR IGNORE INTO agent_skill_versions(skill_id,revision,files) VALUES (?1,?2,?3)",params![skill["id"].as_str().unwrap(),revision,skill["files"].to_string()]).map_err(|e|e.to_string())?;
   s.conn.execute("INSERT INTO agent_skill_library(id,owner,profile_id,name,description,revision) VALUES (?1,?2,?3,?4,?5,?6) ON CONFLICT(id) DO UPDATE SET name=excluded.name,description=excluded.description,revision=excluded.revision WHERE owner=excluded.owner",params![skill["id"].as_str().unwrap(),owner,key,skill["name"].as_str().unwrap(),skill["description"].as_str().unwrap(),revision]).map_err(|e|e.to_string())?;
   s.conn.execute("INSERT OR IGNORE INTO agent_skill_directories VALUES (?1,?2,'[\"scripts\",\"references\",\"assets\"]')",params![skill["id"].as_str().unwrap(),revision]).map_err(|e|e.to_string())?;
  }
  profile.as_object_mut().unwrap().remove("cisSkillBundles");
  s.conn.execute("INSERT INTO agent_profiles(id,owner,project_id,config) VALUES (?1,?2,'',?3) ON CONFLICT(id) DO UPDATE SET config=excluded.config WHERE owner=excluded.owner",params![key,owner,profile.to_string()]).map_err(|e|e.to_string())?;
 }
 for (key,raw) in previous {let mut profile:Value=serde_json::from_str(&raw).map_err(|e|e.to_string())?;if profile["cisManaged"]==true&&!ids.contains(&key){profile["cisAvailable"]=json!(false);s.conn.execute("UPDATE agent_profiles SET config=?1 WHERE id=?2 AND owner=?3",params![profile.to_string(),key,owner]).map_err(|e|e.to_string())?;
  // Retain conversations and immutable run snapshots, clearing only future selections owned by this account.
  s.conn.execute("UPDATE settings SET value='' WHERE value=?1 AND key IN (SELECT 'agent_profile:'||id FROM agent_sessions WHERE owner_key=?2)",params![key,owner]).map_err(|e|e.to_string())?;
 }}
 tx.commit().map_err(|e|e.to_string())?;Ok(())
}
fn matches_binding(names:&[Value],tool:&Value)->bool {
 // Explicit tools/list selections must not grant a same-named resource/prompt adapter.
 names.is_empty() || tool.get("kind").is_none() && names.contains(&tool["name"])
}
/// Resolve portable public service + original tool names against the current local discovery snapshot.
pub(crate) fn resolve_bindings(s:&Store,session:&str,p:&mut Value)->Result<(),String>{
 if p["cisManaged"]!=true{return Ok(());}
 let servers=crate::agent_mcp::list(s)?;let definitions=crate::agent_mcp::binding_tools_for(s,session)?;let mut tools=Vec::new();let mut missing=Vec::new();
 for binding in p["cisMcpBindings"].as_array().into_iter().flatten(){let server=servers.as_array().unwrap().iter().find(|v|v["plugin"]["cisManaged"]==true&&v["plugin"]["cisServiceId"]==binding["serviceId"]&&v["enabled"]==true);
  let Some(server)=server else{missing.push(binding["serviceId"].as_str().unwrap_or("").to_owned());continue};
  let names=binding["tools"].as_array().unwrap();let mut matched=std::collections::HashSet::new();
  for (service,tool,name) in &definitions{if service==server["id"].as_str().unwrap_or_default()&&matches_binding(names,tool){tools.push(name.to_owned());matched.insert(tool["name"].as_str().unwrap_or("").to_owned());}}
  if names.is_empty() && matched.is_empty() || names.iter().any(|n|!matched.contains(n.as_str().unwrap_or(""))){missing.push(binding["serviceId"].as_str().unwrap_or("").to_owned());}
 }
 if tools.len()>64{tools.clear();missing.push("关联工具超过64项，请在CIS中指定工具范围".into());}
 p["mcpTools"]=json!(tools);p["cisSyncWarning"]=if missing.is_empty(){Value::Null}else{json!(format!("关联公共MCP尚不可用：{}，请刷新公共MCP目录",missing.join("、")))};Ok(())
}
pub(crate) async fn refresh(core:&Arc<AppState>)->Result<(),String>{
 let request=uuid::Uuid::new_v4().to_string();
 let identity={let s=core.store.lock().map_err(|e|e.to_string())?;let identity=crate::cis_models::credentials(&s)?;s.set_setting(&format!("cis_agent_fetch:{}",identity.0),&request)?;identity};
 let mut response=crate::cis_models::client()?.get(format!("{}/api/v1/keeper/agents",identity.1)).header("API-TOKEN",&identity.2).send().await.map_err(|_|"无法获取CIS智能体目录")?;
 if response.status()==reqwest::StatusCode::NOT_FOUND{return Ok(());}if !response.status().is_success(){return Err("CIS智能体目录不可用或登录已过期".into());}
 let mut bytes=Vec::new();while let Some(chunk)=response.chunk().await.map_err(|_|"读取智能体目录失败")?{if bytes.len()+chunk.len()>8*1024*1024{return Err("智能体同步目录超过8 MiB".into());}bytes.extend_from_slice(&chunk);}
 let data:Value=serde_json::from_slice(&bytes).map_err(|_|"智能体目录JSON无效")?;if data["success"]!=true||data["code"]!=200||data["data"]["schemaVersion"]!=1{return Err("智能体目录协议不兼容".into());}
 let s=core.store.lock().map_err(|e|e.to_string())?;if crate::cis_models::credentials(&s)?!=identity{return Err("登录账号已切换，丢弃智能体同步结果".into());}if s.get_setting(&format!("cis_agent_fetch:{}",identity.0))?.as_deref()!=Some(&request){return Ok(());}apply(&s,&identity.0,&data["data"]["items"])
}
pub(crate) async fn ensure(core:&Arc<AppState>,sink:Arc<dyn crate::EventSink>)->Result<(),String>{
 let due={let s=core.store.lock().map_err(|e|e.to_string())?;let owner=crate::agent_account::owner(&s)?;if owner=="guest"{return Ok(());}let key=format!("cis_agent_checked:{owner}");let now=chrono::Utc::now().timestamp();let old=s.get_setting(&key)?.and_then(|v|v.parse::<i64>().ok()).unwrap_or(0);if now-old<60{false}else{s.set_setting(&key,&now.to_string())?;true}};
 if due{let core=core.clone();tokio::spawn(async move{match refresh(&core).await{Ok(())=>sink.emit_json("keeper-agent-catalog",json!(true)),Err(error)=>crate::log_error(&format!("CIS智能体同步失败：{error}"))}});}Ok(())
}
#[cfg(test)] mod tests {
 use super::*;
 fn fixture()->Store{let s=Store{conn:rusqlite::Connection::open_in_memory().unwrap()};s.conn.execute_batch("CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT);CREATE TABLE agent_sessions(id TEXT PRIMARY KEY,owner_key TEXT);INSERT INTO agent_sessions VALUES('a','alice'),('b','bob');").unwrap();s}
 fn row()->Value{json!({"id":"shared-agent","name":"Analyst","icon":"","systemPrompt":"Use evidence","modelId":"model-one","revision":"r1","enabled":true,"shared":true,"ownerName":"Admin","skills":[{"ref":"analysis","name":"Analysis","description":"Statistical analysis","content":"Read data before calculating."},{"ref":"system:earth-workbench","content":""}],"mcps":[{"serviceId":"stats","tools":["query_data"]}]})}
 #[test]fn mirrors_and_skills_are_isolated_versioned_and_removed_without_history_deletion(){
  let s=fixture();let mut item=row();apply(&s,"alice",&json!([item.clone()])).unwrap();apply(&s,"bob",&json!([item.clone()])).unwrap();let a=id("alice","shared-agent");let b=id("bob","shared-agent");assert_ne!(a,b);
  assert_eq!(s.conn.query_row("SELECT count(*) FROM agent_profiles",[],|r|r.get::<_,i64>(0)).unwrap(),2);
  let raw:String=s.conn.query_row("SELECT config FROM agent_profiles WHERE id=?1",[&a],|r|r.get(0)).unwrap();let profile:Value=serde_json::from_str(&raw).unwrap();assert_eq!(profile["modelId"],"cis-model:alice:model-one");assert_eq!(profile["skills"][1],"system:earth-workbench");assert!(profile["mcpTools"].as_array().unwrap().is_empty());
  item["revision"]=json!("r2");item["skills"][0]["content"]=json!("New instructions");apply(&s,"alice",&json!([item])).unwrap();assert_eq!(s.conn.query_row("SELECT count(*) FROM agent_skill_versions",[],|r|r.get::<_,i64>(0)).unwrap(),3);
  s.set_setting("agent_profile:a",&a).unwrap();s.set_setting("agent_profile:b",&b).unwrap();apply(&s,"alice",&json!([])).unwrap();assert_eq!(s.get_setting("agent_profile:a").unwrap().unwrap(),"");assert_eq!(s.get_setting("agent_profile:b").unwrap().unwrap(),b);
  assert_eq!(s.conn.query_row("SELECT count(*) FROM agent_profiles",[],|r|r.get::<_,i64>(0)).unwrap(),2);assert_eq!(s.conn.query_row("SELECT count(*) FROM agent_sessions",[],|r|r.get::<_,i64>(0)).unwrap(),2);
 }
 #[test]fn named_function_selection_does_not_grant_same_named_resource_or_prompt(){
  let names=vec![json!("query_data")];assert!(matches_binding(&names,&json!({"name":"query_data"})));
  assert!(!matches_binding(&names,&json!({"name":"query_data","kind":"resources/read"})));
  assert!(!matches_binding(&names,&json!({"name":"query_data","kind":"prompts/get"})));
  assert!(!matches_binding(&names,&json!({"name":"export_data"})));
  assert!(matches_binding(&[],&json!({"name":"query_data","kind":"resources/read"})));
 }
 #[test]fn unavailable_bound_mcp_blocks_new_model_requests_without_loosening_scope(){
  let mut profile=definitions(&json!([row()]),"alice").unwrap().remove(0);
  profile["cisSyncWarning"]=json!("关联公共MCP尚不可用");assert!(crate::agent_profiles::validate_snapshot(&profile).is_err());
  profile["cisSyncWarning"]=Value::Null;assert!(crate::agent_profiles::validate_snapshot(&profile).is_ok());
 }
 #[test]fn malformed_catalog_does_not_replace_valid_mirrors(){
  let s=fixture();apply(&s,"alice",&json!([row()])).unwrap();let mut bad=row();bad["skills"][0]["ref"]=json!("../../escape");assert!(apply(&s,"alice",&json!([bad])).is_err());assert!(apply(&s,"alice",&json!([row(),row()])).is_err());
  assert_eq!(s.conn.query_row("SELECT count(*) FROM agent_profiles",[],|r|r.get::<_,i64>(0)).unwrap(),1);assert_eq!(s.conn.query_row("SELECT count(*) FROM agent_skill_versions",[],|r|r.get::<_,i64>(0)).unwrap(),1);
 }
}
