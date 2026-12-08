//! Bounded lexical discovery over the response's already-authorized capabilities.
use crate::store::Store;
use rusqlite::params;
use serde_json::{Value,json};
use std::collections::BTreeSet;

pub(crate) const PROMPT:&str="\n[按需发现能力]\n当前仅提供与本轮输入优先匹配的技能索引及 MCP 工具定义，未展示不代表能力不存在。需要的能力未出现、关键词匹配不足或任务进入新阶段时，先调用 search_capabilities，用任务名称、领域或服务名称检索；命中的 MCP 工具定义将在下一轮提供，技能仍须 load_skill 读取正文。可换中英文关键词继续检索，但无新条件时不重复相同搜索。工具名必须逐字使用当前tools列表中的名称，禁止根据历史或哈希格式猜测；未提供的MCP工具先搜索加载。发现工具不授予额外权限，也不表示操作已执行。\n";
pub(crate) fn definition()->Value{
    json!({"type":"function","function":{"name":"search_capabilities","description":"搜索本轮允许的 MCP 工具和技能，按名称/描述检索（支持中英文关键词）。自动加载最多6个命中MCP工具的参数定义供下一轮调用；返回最多8项技能索引，正文需load_skill。未命中可换领域/服务关键词；不连接新服务、不扩大权限、不执行业务操作。","parameters":{"type":"object","properties":{"query":{"type":"string","minLength":1,"maxLength":500},"kind":{"type":"string","enum":["all","tools","skills"]}},"required":["query"],"additionalProperties":false}}})
}
fn normalize(text:&str)->String{
    let mut t=text.to_lowercase();
    // Small bilingual vocabulary aids discovery, but is never an authorization rule.
    for (a,b) in [("国内生产总值"," gdp gross domestic product "),("国家统计局"," nbs statistics national "),("年度"," annual yearly "),("全国"," national china "),("查询"," query "),("哨兵"," sentinel "),("卫星"," satellite "),("影像"," imagery image "),("遥感"," remote sensing "),("下载"," download "),("检索"," search "),("搜索"," search "),("网页"," web page "),("统计"," statistics "),("平均"," mean average "),("行政区划"," region boundary "),("边界"," boundary "),("地球"," earth globe "),("分割"," segmentation sam "),("演示文稿"," ppt powerpoint "),("导出"," export ")] {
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
        let description=entry["description"].as_str().unwrap_or("");
        let label=if tools{format!("{} {}",n,description.split(':').next().unwrap_or(""))}else{n.to_owned()};
        let weight=if query.trim().eq_ignore_ascii_case(n){10000}else{score(query,&label,description)};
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
fn blocked_tools(query:&str)->Vec<&'static str>{
    let mut blocked=Vec::new();
    if ["不要调用命令","不调用命令","不要运行命令","不执行命令","不要调用任何命令","do not run commands","don't run commands"].iter().any(|v|query.to_lowercase().contains(v)){
        blocked.extend(["run_command","run_tests"]);
    }
    let no_files=["不要读写文件","不要调用命令或读写文件","不读写项目文件","不读写任何文件"].iter().any(|v|query.contains(v));
    if no_files || ["不创建文件","不要创建文件","不写入文件","不要写入文件"].iter().any(|v|query.contains(v)){
        blocked.extend(["write_file","apply_patch"]);
    }
    if no_files{blocked.extend(["read_file","read_files","list_directory","search_files"]);}
    blocked
}
pub(crate) fn initialize(s:&Store,session:&str,response:&str,query:&str,tools:&[Value],guidance:&Value)->Result<Value,String>{
    let _=read(s,session,response)?;
    let mcp:Vec<_>=tools.iter().filter(|t|t["function"]["name"].as_str().unwrap_or("").starts_with("mcp_")).cloned().collect();
    let bounded_query:String=query.chars().take(2000).collect();
    let loaded=names(&ranked(&bounded_query,&mcp,4,true));
    let state=json!({"version":1,"allowedTools":names(&mcp),"loadedTools":loaded,"blockedNativeTools":blocked_tools(query)});
    s.conn.execute("UPDATE agent_messages SET model_metadata=json_set(model_metadata,'$.capabilityDiscovery',json(?3)) WHERE session_id=?1 AND id=?2",params![session,response,state.to_string()]).map_err(|e|e.to_string())?;
    let mut selected=guidance.clone();
    selected["skills"]=json!(ranked(&bounded_query,guidance["skills"].as_array().map(Vec::as_slice).unwrap_or(&[]),8,false));
    selected["catalogTruncated"]=json!(selected["skills"].as_array().map(Vec::len)!=guidance["skills"].as_array().map(Vec::len)); // Full authorized index remains available through discovery.
    Ok(selected)
}
pub(crate) fn filter(metadata:&Value,tools:&mut Vec<Value>){
    if metadata["capabilityDiscovery"]["version"]!=1{return;}
    let loaded=metadata["capabilityDiscovery"]["loadedTools"].as_array();
    tools.retain(|t|{
        let n=&t["function"]["name"];
        !metadata["capabilityDiscovery"]["blockedNativeTools"].as_array().is_some_and(|v|v.contains(n)) && (!n.as_str().unwrap_or("").starts_with("mcp_") || loaded.is_some_and(|v|v.contains(n)))
    });
}
/// A guessed or not-yet-loaded function must never be treated as a configured tool.
pub(crate) fn guard_call(s:&Store,session:&str,response:&str,name:&str)->Result<(),String>{
    let metadata=read(s,session,response)?;
    if metadata["capabilityDiscovery"]["blockedNativeTools"].as_array().is_some_and(|a|a.iter().any(|n|n.as_str()==Some(name))){return Err("本轮用户明确禁止此本机工具操作；未执行。请使用允许的查询、计算或文字回答，不换工具绕过用户限制。".into());}
    if !name.starts_with("mcp_"){return Ok(());}
    if metadata["capabilityDiscovery"]["version"]==1 && !metadata["capabilityDiscovery"]["loadedTools"].as_array().is_some_and(|a|a.iter().any(|n|n.as_str()==Some(name))){
        return Err("此MCP工具未在本轮加载或名称不在工具目录中；尚未连接服务、未执行操作。请先用search_capabilities按任务关键词发现能力，下一轮逐字使用提供的工具名称和参数，不猜测工具名。".into());
    }
    Ok(())
}
pub(crate) fn recover_unknown_tool(s:&Store,session:&str,response:&str)->Value{
    let result=read(s,session,response).and_then(|m|{
        let query:String=m["taskGoal"].as_str().unwrap_or("").chars().take(500).collect();
        search(s,session,response,&json!({"query":query,"kind":"tools"}))
    });
    match result{Ok(v)=>v,Err(_)=>json!({"notice":"请用search_capabilities按任务关键词重新发现；原操作未执行。"})}
}
fn recent_year_count(goal:&str)->Option<i32>{
    if ["最近五个完整年度","最近五年","近五年","最近5个完整年度","最近5年"].iter().any(|t|goal.contains(t)){Some(5)}else{None}
}
pub(crate) fn observe_public_years(s:&Store,session:&str,response:&str,result:&Value)->Result<(),String>{
    let Some(text)=result["output"].as_str() else{return Ok(())};
    let Ok(data)=serde_json::from_str::<Value>(text) else{return Ok(())};
    let metadata=read(s,session,response)?;let mut years=metadata["publicDataLatestYears"].as_object().cloned().unwrap_or_default();let mut candidates=metadata["publicDataAnnualCandidates"].as_array().cloned().unwrap_or_default();let mut references=metadata["publicDataReferences"].as_array().cloned().unwrap_or_default();
    if let Some(items)=data["items"].as_array(){for item in items.iter().take(200){
        if references.len()<256 && !references.iter().any(|r|r["datasetId"]==item["datasetId"] && r["indicatorId"]==item["indicatorId"] && r["regionCode"]==item["regionCode"]){references.push(json!({"datasetId":item["datasetId"],"rootId":item["rootId"],"indicatorId":item["indicatorId"],"regionCode":item["regionCode"],"regionName":item["regionName"],"frequency":item["frequency"],"name":item["name"].as_str().unwrap_or("").chars().take(80).collect::<String>()}));}
        if item["frequency"]!="YY"{continue;}
        let Some(id)=item["datasetId"].as_str().filter(|v|v.len()==32 && v.bytes().all(|c|c.is_ascii_hexdigit())) else{continue};
        let Some(year)=item["latestPeriod"].as_str().and_then(|v|v.get(..4)).and_then(|v|v.parse::<i32>().ok()).filter(|v|(1900..=2200).contains(v)) else{continue};
        let existing=years.get(id).and_then(Value::as_i64).unwrap_or(0) as i32;
        years.insert(id.to_owned(),json!(year.max(existing)));
        if candidates.len()<64 && !candidates.iter().any(|v|v["indicatorId"]==item["indicatorId"] && v["datasetId"]==item["datasetId"]){candidates.push(item.clone());}
    }}
    s.conn.execute("UPDATE agent_messages SET model_metadata=json_set(model_metadata,'$.publicDataLatestYears',json(?3),'$.publicDataAnnualCandidates',json(?4),'$.publicDataReferences',json(?5)) WHERE session_id=?1 AND id=?2",params![session,response,json!(years).to_string(),json!(candidates).to_string(),json!(references).to_string()]).map_err(|e|e.to_string())?;Ok(())
}
fn compact_public_record(item:&Value)->Value{
    json!({"datasetId":item["datasetId"],"rootId":item["rootId"],"indicatorId":item["indicatorId"],"name":item["name"].as_str().unwrap_or("").chars().take(60).collect::<String>(),"frequency":item["frequency"],"regionCode":item["regionCode"],"regionName":item["regionName"],"latestPeriod":item["latestPeriod"]})
}
pub(crate) fn annotate_public_catalog(s:&Store,session:&str,response:&str,args:&Value,result:&mut Value)->Result<(),String>{
    let Some(text)=result["output"].as_str() else{return Ok(())};let Ok(data)=serde_json::from_str::<Value>(text) else{return Ok(())};
    let Some(items)=data["items"].as_array() else{return Ok(())};let m=read(s,session,response)?;let goal=m["taskGoal"].as_str().unwrap_or("");
    let wants_annual=goal.contains('年') && !["季度","每月","月度","Q1","Q2","Q3","Q4"].iter().any(|v|goal.contains(v));
    let mut ranked:Vec<_>=items.iter().enumerate().map(|(i,r)|{
        let name=r["name"].as_str().unwrap_or("");
        let title=name.split(['(','（']).next().unwrap_or(name).trim();
        let plain=|v:&str|v.chars().filter(|c|c.is_alphanumeric()).collect::<String>().to_lowercase();
        let exact=title.chars().count()>=3 && plain(goal).contains(&plain(title));
        let gdp_alias=goal.to_lowercase().contains("gdp") && title=="国内生产总值" && !["支出法","收入法","生产法","不变价","指数"].iter().any(|q|goal.contains(q));
        // Catalog definitions are often very long. They must not outrank a
        // directly requested indicator merely by matching common prose words.
        let weight=score(goal,name,"") + if exact||gdp_alias{500+title.chars().count()*5}else{0} + if wants_annual && r["frequency"]=="YY"{100}else{0};(weight,i,compact_public_record(r))
    }).collect();ranked.sort_by(|a,b|b.0.cmp(&a.0).then(a.1.cmp(&b.1)));
    result["datasetSummary"]=json!(ranked.into_iter().take(8).map(|(_,_,r)|r).collect::<Vec<_>>());
    let page=args["page"].as_u64().unwrap_or(1);
    result["catalogNotice"]=json!({"page":page,"returnedItems":items.len(),"sourceTotal":data["total"],"nextSearchArgs":if page<100 && !items.is_empty() && data["total"].as_u64().is_some_and(|n|n>items.len() as u64){json!({"query":args["query"],"page":page+1})}else{Value::Null},"suggestedSearchArgs":if args["query"].as_str().unwrap_or("").to_lowercase().contains("gdp"){json!({"query":"国内生产总值","page":1})}else{Value::Null},"notice":"本页精简候选不是全部结果；标识须同条成组使用。普通GDP默认现价总量，年度优先YY；亿元不等于百分点或指数。没有精确匹配时用中文全称或nextSearchArgs读取下一页，不重复同一查询第一页。完整记录仍在快照。"});Ok(())
}
pub(crate) fn annotate_public_missing(s:&Store,session:&str,response:&str,result:&mut Value)->Result<(),String>{
    let Some(text)=result["output"].as_str() else{return Ok(())};let Ok(data)=serde_json::from_str::<Value>(text) else{return Ok(())};
    let Some(items)=data["items"].as_array() else{return Ok(())};
    if !items.iter().all(|i|i["value"].is_null()){return Ok(());}
    let m=read(s,session,response)?;
    let goal=m["taskGoal"].as_str().unwrap_or("");
    let available:Vec<_>=m["publicDataAnnualCandidates"].as_array().cloned().unwrap_or_default().into_iter().filter(|v|!goal.contains("亿元") || v["name"].as_str().unwrap_or("").contains("亿元")).collect();
    let candidates:Vec<_>=ranked(goal,&available,4,false).iter().map(compact_public_record).collect();
    result["missingDataNotice"]=json!("本次查询未取得数值，不代表全国数据没有发布；不得推断发布日期。先核对数据集/指标的频率、单位和地区。季度SS指标不能仅靠改成YY来替代年度指标；年度查询优先使用目录中真实的YY候选。尚未获得用户请求的数值，不能据此按任务完成收尾。");
    result["observedAnnualCandidates"]=json!(candidates);Ok(())
}
fn decimal_micros(item:&Value)->Option<i128>{
    if !item["value"].is_number(){return None;}
    let encoded=item["value"].to_string();let raw=item["rawValue"].as_str().unwrap_or(&encoded).trim();
    let negative=raw.starts_with('-');let unsigned=raw.strip_prefix('-').unwrap_or(raw);let mut parts=unsigned.split('.');let whole=parts.next()?;let fraction=parts.next().unwrap_or("");
    if parts.next().is_some() || whole.is_empty() || fraction.len()>6 || !whole.bytes().all(|c|c.is_ascii_digit()) || !fraction.bytes().all(|c|c.is_ascii_digit()){return None;}
    let number=whole.parse::<i128>().ok()?.checked_mul(1_000_000)?.checked_add(if fraction.is_empty(){0}else{fraction.parse::<i128>().ok()?.checked_mul(10i128.pow((6-fraction.len()) as u32))?})?;
    if negative{number.checked_neg()}else{Some(number)}
}
fn decimal_text(value:i128)->String{
    let negative=value<0;let abs=value.unsigned_abs();let whole=abs/1_000_000;let fraction=abs%1_000_000;
    if fraction==0{format!("{}{whole}",if negative{"-"}else{""})}else{format!("{}{whole}.{}",if negative{"-"}else{""},format!("{fraction:06}").trim_end_matches('0'))}
}
fn compute_single_mean(items:&[Value])->Option<Value>{
    let first=items.first()?;
    if items.len()>1000 || ["indicatorId","regionCode","unit"].iter().any(|k|!first[*k].is_string()) || items.iter().any(|i|i["indicatorId"]!=first["indicatorId"] || i["regionCode"]!=first["regionCode"] || i["unit"]!=first["unit"] || !i["period"].as_str().is_some_and(|p|p.ends_with("YY"))){return None;}
    let mut sum=0i128;for item in items{sum=sum.checked_add(decimal_micros(item)?)?;}
    let count=items.len() as i128;let mut mean=sum/count;
    if (sum%count).unsigned_abs()*2>=count as u128{mean=mean.checked_add(if sum<0{-1}else{1})?;}
    Some(json!({"count":items.len(),"sum":decimal_text(sum),"mean":decimal_text(mean),"unit":first["unit"],"indicatorId":first["indicatorId"],"regionCode":first["regionCode"],"scope":"程序对本次返回的同指标、地区、单位、年度记录计算非加权算术平均。十进制整数计算，mean/sum为精确十进制文本，平均值四舍五入至最多6位小数；不代表未返回年份或其他系列。","verified":true}))
}
pub(crate) fn annotate_public_mean(s:&Store,session:&str,response:&str,result:&mut Value)->Result<(),String>{
    let m=read(s,session,response)?;let goal=m["taskGoal"].as_str().unwrap_or("");
    if !["平均","mean","average"].iter().any(|v|goal.contains(v)){return Ok(());}
    let Some(text)=result["output"].as_str() else{return Ok(())};let Ok(data)=serde_json::from_str::<Value>(text) else{return Ok(())};
    let Some(items)=data["items"].as_array() else{return Ok(())};
    if recent_year_count(goal).is_some() && items.len()!=5{return Ok(());}
    if let Some(stats)=compute_single_mean(items){result["computedStatistics"]=stats;}Ok(())
}
fn validate_public_references(metadata:&Value,args:&Value)->Result<(),String>{
    let Some(refs)=metadata["publicDataReferences"].as_array() else{return Ok(())};
    let matching:Vec<_>=refs.iter().filter(|r|r["datasetId"]==args["datasetId"] && r["rootId"].is_string()).collect();
    if matching.is_empty(){return Ok(());}
    let goal=metadata["taskGoal"].as_str().unwrap_or("");
    let gdp=goal.to_lowercase().contains("gdp") || goal.contains("国内生产总值");
    let qualifiers=["不变价","支出法","收入法","增长","指数","贡献","拉动","民族"];
    let explicit_basis=qualifiers.iter().any(|q|goal.contains(q) && !["不要","不使用","不是","不采用","非"].iter().any(|p|goal.contains(&format!("{p}{q}"))));
    if gdp && !explicit_basis && !["同比","环比","增速"].iter().any(|q|goal.contains(q)){
        if let Some(ids)=args["indicatorIds"].as_array(){for reference in &matching{
            if ids.contains(&reference["indicatorId"]) && qualifiers.iter().any(|q|reference["name"].as_str().unwrap_or("").contains(q)){
                return Err("本轮未指定GDP特殊口径，默认查询普通现价总量；不能用不变价、支出法、增长率、指数等替代。所选指标与该默认口径不符，原查询未执行。请用search_datasets查询中文全名‘国内生产总值’，优先名称精确匹配、单位亿元、频率YY的全国指标；本页没有时读取后续页。用户明确指定特殊口径时才使用该口径。".into());
            }
        }}
    }
    if !matching.iter().any(|r|r["rootId"]==args["rootId"]){return Err(format!("datasetId和rootId与本轮实际目录记录不一致，原查询未执行。请从同一记录成组复制，不把datasetId当rootId。正确来源记录：{}",matching[0]));}
    if let Some(regions)=args["regions"].as_array(){for region in regions{
        if let Some(expected)=matching.iter().find(|r|r["regionName"].is_string() && r["regionName"]==region["name"] && r["regionCode"].is_string()){
            if expected["regionCode"]!=region["code"]{return Err(format!("地区名称与本轮目录中的真实地区代码不一致，原查询未执行，不猜行政代码。请复制来源记录的regionCode：{}",expected));}
        }
    }}Ok(())
}
fn validate_recent_years(goal:&str,latest:Option<i32>,calendar_year:i32,args:&Value)->Result<(),String>{
    let Some(count)=recent_year_count(goal) else{return Ok(())};
    if args["frequency"]!="YY"{return Ok(());}
    let end=latest.unwrap_or(calendar_year-1).min(calendar_year-1);
    let Some(requested_end)=args["endTime"].as_str().and_then(|v|v.parse::<i32>().ok()) else{return Ok(())};
    if requested_end<end{return Err(format!("本轮要求最近{count}个完整年度；根据当前日期和本轮数据源目录，候选范围为{}—{end}年，不能把截至{requested_end}年的旧窗口当作最近年度。原查询未执行；请核对目录latestPeriod并重新提交正确时间范围，不按训练知识截止年推断。",end-count+1));}Ok(())
}
pub(crate) fn guard_public_years(s:&Store,session:&str,response:&str,args:&Value)->Result<(),String>{
    use chrono::Datelike;
    let metadata=read(s,session,response)?;
    validate_public_references(&metadata,args)?;
    let latest=args["datasetId"].as_str().and_then(|id|metadata["publicDataLatestYears"][id].as_i64()).map(|y|y as i32);
    validate_recent_years(metadata["taskGoal"].as_str().unwrap_or(""),latest,chrono::Local::now().year(),args)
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
        assert!(guard_call(&s,"s","r",all[0]["function"]["name"].as_str().unwrap()).is_err());
        assert!(guard_call(&s,"s","r","mcp_guessed_hash").is_err());
        let result=search(&s,"s","r",&json!({"query":"GDP"})).unwrap();
        assert!(guard_call(&s,"s","r",all[0]["function"]["name"].as_str().unwrap()).is_ok());
        assert_eq!(result["tools"].as_array().unwrap().len(),1); // Not the second, unassociated tool.
        assert_eq!(result["skills"][0]["name"],"system:statistics");
        let raw:String=s.conn.query_row("SELECT model_metadata FROM agent_messages",[],|r|r.get(0)).unwrap();
        let mut sent=all.clone();filter(&serde_json::from_str::<Value>(&raw).unwrap(),&mut sent);assert_eq!(sent.len(),1);
        s.conn.execute("UPDATE agent_messages SET model_metadata=json_set(model_metadata,'$.capabilityDiscovery.blockedNativeTools',json('[\"run_command\"]'))",[]).unwrap();
        assert!(guard_call(&s,"s","r","run_command").is_err());
        s.conn.execute("UPDATE agent_messages SET model_metadata=json_set(model_metadata,'$.taskGoal','国内生产总值')",[]).unwrap();
        let annual=json!({"items":[{"datasetId":"00000000000000000000000000000001","rootId":"root","indicatorId":"indicator","name":"国内生产总值 (亿元)","frequency":"YY","latestPeriod":"2025"}]});
        observe_public_years(&s,"s","r",&json!({"output":annual.to_string()})).unwrap();
        let mut missing=json!({"output":json!({"items":[{"value":null}]}).to_string()});
        annotate_public_missing(&s,"s","r",&mut missing).unwrap();
        assert!(missing["missingDataNotice"].as_str().unwrap().contains("不代表"));
        assert_eq!(missing["observedAnnualCandidates"][0]["datasetId"],"00000000000000000000000000000001");
        s.conn.execute("UPDATE agent_messages SET model_metadata=json_set(model_metadata,'$.taskGoal','查询2025年全国国内生产总值（亿元）')",[]).unwrap();
        let mut catalog=json!({"output":json!({"total":2,"items":[{"name":"支出法国内生产总值 (亿元)","frequency":"YY","definition":"查询全国国内生产总值数据".repeat(100)},{"name":"国内生产总值 (亿元)","frequency":"YY","definition":""}]}).to_string()});
        annotate_public_catalog(&s,"s","r",&json!({}),&mut catalog).unwrap();
        assert_eq!(catalog["datasetSummary"][0]["name"],"国内生产总值 (亿元)");

        s.conn.execute("UPDATE agent_mcp_servers SET project_ids='[\"q\"]'",[]).unwrap();
        assert!(search(&s,"s","r",&json!({"query":"GDP"})).unwrap()["tools"].as_array().unwrap().is_empty());
    }
    #[test]fn explicit_native_restrictions_remove_definitions(){
        let b=blocked_tools("不要调用命令，不创建文件");assert!(b.contains(&"run_command"));assert!(b.contains(&"write_file"));assert!(!b.contains(&"read_file"));
        assert!(blocked_tools("查询数据").is_empty());
        let mut tools=vec![json!({"function":{"name":"run_command"}}),json!({"function":{"name":"read_tool_result"}})];
        filter(&json!({"capabilityDiscovery":{"version":1,"loadedTools":[],"blockedNativeTools":b}}),&mut tools);assert_eq!(names(&tools),vec!["read_tool_result"]);
    }
    #[test]fn english_gdp_query_prefers_statistics_over_generic_search(){
        let tools=vec![json!({"function":{"name":"mcp_files_hash","description":"MCP 服务 IDE / search_file: search files"}}),json!({"function":{"name":"mcp_stats_hash","description":"MCP 服务 CIS 公开数据 / search_datasets: 在国家统计局搜索数据集和指标；年度全国国内生产总值"}})];
        let found=ranked("search annual national GDP indicator 2025",&tools,1,true);
        assert_eq!(found[0]["function"]["name"],"mcp_stats_hash");
    }
    #[test]fn public_references_reject_mixed_roots_and_guessed_regions(){
        let meta=json!({"publicDataReferences":[{"datasetId":"d","rootId":"r","regionName":"全国","regionCode":"000"}]});
        assert!(validate_public_references(&meta,&json!({"datasetId":"d","rootId":"d"})).is_err());
        assert!(validate_public_references(&meta,&json!({"datasetId":"d","rootId":"r","regions":[{"name":"全国","code":"100"}]})).is_err());
        assert!(validate_public_references(&meta,&json!({"datasetId":"d","rootId":"r","regions":[{"name":"全国","code":"000"}]})).is_ok());
        assert!(validate_public_references(&meta,&json!({"datasetId":"unknown","rootId":"r"})).is_ok());
        let mut basis=json!({"taskGoal":"查询2024年全国GDP（亿元）","publicDataReferences":[{"datasetId":"d","rootId":"r","indicatorId":"i","name":"国内生产总值 (不变价) 累计值 (亿元)"}]});
        let args=json!({"datasetId":"d","rootId":"r","indicatorIds":["i"]});
        assert!(validate_public_references(&basis,&args).is_err());
        basis["taskGoal"]=json!("查询2024年不变价GDP");assert!(validate_public_references(&basis,&args).is_ok());
        basis["taskGoal"]=json!("查询2024年GDP，不要不变价");assert!(validate_public_references(&basis,&args).is_err());
    }
    #[test]fn returned_mean_is_computed_without_mixing_missing_values_or_units(){
        let values=[1173823.0,1234029.4,1294271.7,1348066.2,1401879.2];
        let mut items:Vec<_>=values.iter().enumerate().map(|(i,v)|json!({"value":v,"indicatorId":"gdp","regionCode":"nation","unit":"亿元","period":format!("{}YY",2021+i)})).collect();
        assert_eq!(compute_single_mean(&items).unwrap()["mean"],"1290413.9");
        items[0]["value"]=Value::Null;assert!(compute_single_mean(&items).is_none());items[0]["value"]=json!(values[0]);
        items[0]["unit"]=json!("%");assert!(compute_single_mean(&items).is_none());
        let large=json!({"value":1000000000000.1,"rawValue":"1000000000000.100001"});
        assert_eq!(decimal_micros(&large),Some(1000000000000100001));
        assert_eq!(decimal_text(1000000000000100001),"1000000000000.100001");
    }
    #[test]fn recent_annual_guard_uses_source_year_and_preserves_explicit_ranges(){
        let goal="查询最近五个完整年度GDP";
        assert!(validate_recent_years(goal,Some(2025),2026,&json!({"frequency":"YY","endTime":"2023"})).is_err());
        assert!(validate_recent_years(goal,Some(2025),2026,&json!({"frequency":"YY","endTime":"2025"})).is_ok());
        assert!(validate_recent_years(goal,Some(2023),2026,&json!({"frequency":"YY","endTime":"2023"})).is_ok());
        assert!(validate_recent_years("查询2019至2023年GDP",Some(2025),2026,&json!({"frequency":"YY","endTime":"2023"})).is_ok());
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
