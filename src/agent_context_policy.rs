//! Model-facing context policy. Canonical history and audit records are untouched.
use serde_json::{Value,json};
use crate::store::Store;

pub(crate) fn group_definition()->Value {
    json!({"type":"function","function":{"name":"load_tool_group","description":"按需提供原生工具定义，不执行业务操作、不增加权限。需要地球视图、图层、定位、地理图片或模型发布时先加载 earth。文件、命令、计划工具已提供。","parameters":{"type":"object","properties":{"group":{"type":"string","enum":["earth"]}},"required":["group"],"additionalProperties":false}}})
}
pub(crate) fn load_group(s:&Store,session:&str,response:&str,args:&Value)->Result<Value,String>{
    crate::agent_history::require_active(s,session)?;
    crate::agent_tool_args::validate("load_tool_group",args)?;
    let changed=s.conn.execute("UPDATE agent_messages SET model_metadata=json_set(model_metadata,'$.earthToolsLoaded',json('true')) WHERE id=?1 AND session_id=?2",rusqlite::params![response,session]).map_err(|e|e.to_string())?;
    if changed!=1{return Err("当前回复不存在".into());}
    Ok(json!({"loaded":"earth","scope":"current_response","executionPerformed":false,"permissionsChanged":false,"notice":"后续请求提供地球工具定义；执行仍遵守当前用户要求及审批。"}))
}
pub(crate) fn select_tools(s:&Store,response:&str,tools:&mut Vec<Value>)->Result<(),String>{
    let loaded:bool=s.conn.query_row("SELECT COALESCE(json_extract(model_metadata,'$.earthToolsLoaded'),0) FROM agent_messages WHERE id=?1",[response],|r|r.get(0)).map_err(|e|e.to_string())?;
    let raw:String=s.conn.query_row("SELECT model_metadata FROM agent_messages WHERE id=?1",[response],|r|r.get(0)).map_err(|e|e.to_string())?;
    let metadata:Value=serde_json::from_str(&raw).map_err(|e|e.to_string())?;
    crate::agent_capabilities::filter(&metadata,tools);
    if !loaded {tools.retain(|t|!t["function"]["name"].as_str().unwrap_or("").starts_with("earth_"));}
    Ok(())
}

/// Compact only old, recoverable bulk streams and exact duplicate file reads.
/// Keep distinct source ranges/versions, all current evidence, failures and IDs.
pub(crate) fn project_history(messages:&[Value])->(Vec<Value>,usize) {
    let mut out=messages.to_vec();let mut changed=0;
    let group_starts=out.iter().enumerate().filter(|(_,m)|m["tool_calls"].is_array()).map(|(i,_)|i).collect::<Vec<_>>();
    let recent=group_starts.iter().rev().nth(1).copied().unwrap_or(0);
    let mut seen=std::collections::HashSet::new();
    for i in (0..out.len()).rev(){
        if out[i]["role"]!="tool" {continue;}
        let Ok(mut v)=serde_json::from_str::<Value>(out[i]["content"].as_str().unwrap_or("")) else{continue};
        let original=v.to_string().len();
        // Never compact an error, rejected operation, test result or image evidence here.
        if v["keeperResult"]["status"]!="succeeded" || v["testSummary"]["verdict"]=="failed" || v.get("error").is_some() || v["mcpImages"].is_array(){continue;}
        let key=if v["path"].is_string()&&v["sha256"].is_string()&&v["text"].is_string(){
            Some(json!([v["path"],v["sha256"],v["startLine"],v["startColumn"],v["text"]]).to_string())
        }else{None};
        let duplicate=key.is_some_and(|key|!seen.insert(key));
        let old_bulk=i<recent && v["resultArtifact"].is_object();
        let old_page=i<recent && v["resultId"].is_string() && v["pointer"].is_string() && v["matchedAt"].is_null();
        if !duplicate && !old_bulk && !old_page {continue;}
        if let Some(o)=v.as_object_mut(){for field in ["stdout","stderr","preview","text","matches","entries","results"]{o.remove(field);}}
        v["historyBodyOmitted"]=json!(true);
        v["omissionReason"]=json!(if duplicate{"同路径、版本、范围和正文已在后续消息保留；不是新的文件读取结果"}else{"较早的大结果正文已省略，原文仍按结果 ID 读取；省略不是失败或全量统计"});
        if v.to_string().len()<original {out[i]["content"]=json!(v.to_string());changed+=1;}
    }
    (out,changed)
}

/// Request instrumentation stores sizes only, never prompt bodies or credentials.
pub(crate) fn breakdown(messages:&[Value],tools:&[Value])->Value{
    let mut sizes=serde_json::Map::new();
    for m in messages {let role=m["role"].as_str().unwrap_or("other");let n=sizes.get(role).and_then(Value::as_u64).unwrap_or(0)+m.to_string().len() as u64;sizes.insert(role.into(),json!(n));}
    json!({"messageBytesByRole":sizes,"toolSchemaBytes":json!(tools).to_string().len(),"toolCount":tools.len(),"measurement":"serialized UTF-8 bytes, not tokenizer counts"})
}

/// Conservative wording check, not a semantic proof of coverage or completion.
pub(crate) fn reporting_risk(text:&str,messages:&[Value])->Option<&'static str>{
    if ["平均值","均值","average","mean"].iter().any(|v|text.to_lowercase().contains(v)) && !text.contains("万亿元"){
        let normalized=text.replace([',','，',' ','\n','*','`'],"");
        for message in messages.iter().rev().filter(|m|m["role"]=="tool"){
            let Ok(value)=serde_json::from_str::<Value>(message["content"].as_str().unwrap_or("")) else{continue};
            if value["computedStatistics"]["verified"]!=true{continue;}
            let expected=value["computedStatistics"]["mean"].as_str().map(str::to_owned).or_else(||value["computedStatistics"]["mean"].as_f64().map(|mean|format!("{mean:.6}").trim_end_matches('0').trim_end_matches('.').to_owned()));
            if let Some(expected)=expected{
                let present=normalized.match_indices(&expected).any(|(i,_)|{
                    let before=normalized[..i].chars().next_back();let after=normalized[i+expected.len()..].chars().next();
                    !before.is_some_and(|c|c.is_ascii_digit()||c=='.') && !after.is_some_and(|c|c.is_ascii_digit()||c=='.')
                });
                if !present{return Some("平均值与本轮computedStatistics程序校验不一致；必须使用该工具结果中的mean及原单位，只修正数字，不重新查询或运行命令。");}
                break;
            }
        }
    }

    let clauses=text.split(['。','；','\n','，']).filter(|line|!line.trim_start().starts_with(['>','`'])).map(|line|line.replace([' ','*','`'],"")).filter(|line|!["不能","尚未","未独立","不代表","没有","未证明","未度量","notall"].iter().any(|n|line.to_lowercase().contains(n))).collect::<Vec<_>>();
    let coverage=clauses.iter().any(|flat|["测试已覆盖所有需求","测试覆盖全部需求","测试结果已验证全部验收","所有验收需求均已通过真实测试","所有需求均已通过测试验证","所有需求都已通过测试验证"].iter().any(|s|flat.contains(s)));
    if coverage{return Some("测试结果只能证明已运行用例，尚无独立的全部需求覆盖证明");}
    fn partial(v:&Value)->bool {v["textPreviewOnly"]==true || v["readExtent"]["wholeFileVisible"]==false || v["results"].as_array().is_some_and(|items|items.iter().any(|i|partial(&i["result"])))}
    let has_partial=messages.iter().filter(|m|m["role"]=="tool").filter_map(|m|serde_json::from_str::<Value>(m["content"].as_str().unwrap_or("")).ok()).any(|v|partial(&v));
    if has_partial {
        for flat in &clauses {
        if flat.contains("统计")||flat.contains("用户提供"){continue;}
        for (at,_) in flat.match_indices("全部") {
            let suffix=&flat[at+"全部".len()..];let digits=suffix.chars().take_while(|c|c.is_ascii_digit()).count();
            if digits>0 && suffix.chars().take(30).collect::<String>().contains("注释"){return Some("局部文件预览不能证明注释总数；请删除未独立核实的全量数量或明确统计来源");}
        }}
    }
    None
}

#[cfg(test)]mod tests{
 use super::*;
 fn tool(v:Value)->Value{json!({"role":"tool","tool_call_id":"x","content":v.to_string()})}
    #[test]fn arithmetic_claims_use_returned_program_evidence(){
        let messages=vec![json!({"role":"tool","content":json!({"computedStatistics":{"verified":true,"mean":1290413.9}}).to_string()})];
        assert!(reporting_risk("五年平均值为1,290,213.9亿元",&messages).is_some());
        assert!(reporting_risk("五年平均值为1,290,413.9亿元",&messages).is_none());
        assert!(reporting_risk("平均值为1290413.99亿元",&messages).is_some());
    }
 #[test]fn duplicate_projection_keeps_latest_and_canonical_source(){
  let v=json!({"path":"a","sha256":"v1","startLine":1,"text":"body".repeat(200),"keeperResult":{"status":"succeeded"}});let original=vec![tool(v.clone()),tool(v)];let (out,n)=project_history(&original);assert_eq!(n,1);assert!(out[0]["content"].as_str().unwrap().contains("historyBodyOmitted"));assert!(out[1]["content"].as_str().unwrap().contains("body"));assert!(original[0]["content"].as_str().unwrap().contains("body"));
 }
 #[test]fn distinct_ranges_errors_and_targeted_hits_survive(){
  let v=|start|tool(json!({"path":"a","sha256":"v1","startLine":start,"text":"body","keeperResult":{"status":"succeeded"}}));let original=vec![v(1),v(2),tool(json!({"text":"failure","keeperResult":{"status":"failed"}}))];assert_eq!(project_history(&original).1,0);
 }
 #[test]fn report_checks_distinguish_passed_cases_and_whole_coverage(){
  assert!(reporting_risk("测试已覆盖所有需求",&[]).is_some());
  for text in ["12个测试全部通过","尚未证明测试已覆盖所有需求","已运行用例通过，不代表测试已覆盖所有需求"]{assert!(reporting_risk(text,&[]).is_none());}
  let history=vec![tool(json!({"textPreviewOnly":true}))];assert!(reporting_risk("保留全部20个注释",&history).is_some());assert!(reporting_risk("已保留注释，未独立统计数量",&history).is_none());
 }
 #[test]fn old_bulk_is_referenced_but_targeted_evidence_survives(){
  let group=||json!({"role":"assistant","tool_calls":[{"id":"x"}]});
  let old=tool(json!({"resultArtifact":{"resultId":"saved"},"stdout":"noise".repeat(1000),"exitCode":0,"commandDiagnostics":{"stderr":[{"text":"warning"}]},"keeperResult":{"status":"succeeded"}}));
  let hit=tool(json!({"resultId":"saved","pointer":"/stdout","matchedAt":12,"text":"TARGET_RECORD", "keeperResult":{"status":"succeeded"}}));
  let input=vec![group(),old,group(),hit,group(),tool(json!({"applied":true})),group(),tool(json!({"done":true}))];let (v,n)=project_history(&input);assert_eq!(n,1);let old:Value=serde_json::from_str(v[1]["content"].as_str().unwrap()).unwrap();assert_eq!(old["exitCode"],0);assert!(old["stdout"].is_null());assert!(old["commandDiagnostics"].is_object());assert!(v[3]["content"].as_str().unwrap().contains("TARGET_RECORD"));
 }
 #[test]fn tool_group_discovery_is_response_scoped_and_does_not_execute(){
  let s=Store{conn:rusqlite::Connection::open_in_memory().unwrap()};s.conn.execute_batch("CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT); CREATE TABLE agent_project_trash(project_id TEXT); CREATE TABLE agent_sessions(id TEXT,owner_key TEXT,project_id TEXT,title TEXT,updated_at INTEGER,pinned INTEGER,archived_at INTEGER,deleted_at INTEGER); CREATE TABLE agent_messages(id TEXT,session_id TEXT,model_metadata TEXT); INSERT INTO agent_sessions VALUES('s','guest','p','',0,0,0,0); INSERT INTO agent_messages VALUES('a','s','{}'),('b','s','{}');").unwrap();
  let mut all=crate::agent_files::definitions();select_tools(&s,"a",&mut all).unwrap();assert!(!all.iter().any(|t|t["function"]["name"]=="earth_get_view"));assert!(all.iter().any(|t|t["function"]["name"]=="load_tool_group"));
  assert!(load_group(&s,"s","a",&json!({"group":"arbitrary"})).is_err());let r=load_group(&s,"s","a",&json!({"group":"earth"})).unwrap();assert_eq!(r["executionPerformed"],false);assert_eq!(r["permissionsChanged"],false);
  let mut all=crate::agent_files::definitions();select_tools(&s,"a",&mut all).unwrap();assert!(all.iter().any(|t|t["function"]["name"]=="earth_get_view"));select_tools(&s,"b",&mut all).unwrap();assert!(!all.iter().any(|t|t["function"]["name"]=="earth_get_view"));
 }
}
