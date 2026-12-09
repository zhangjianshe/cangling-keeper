//! Additive, Keeper-owned result metadata; legacy tool payload fields stay intact.
use serde_json::{Value, json};

pub(crate) fn annotate(tool: &str, result: &mut Value, status: &str) {
    if !result.is_object() { *result = json!({"output":result.take()}); }
    // Bound oversized textual results without slicing through UTF-8 or removing
    // structured image references. Leave room for the metadata below.
    while result.to_string().len()>46000 {
        let key=["output","stdout","stderr","error"].into_iter()
            .filter_map(|key|result[key].as_str().map(|s|(key,s.len())))
            .filter(|(_,len)|*len>0).max_by_key(|(_,len)|*len).map(|(key,_)|key);
        let Some(key)=key else {break};
        let text=result[key].as_str().unwrap();let mut end=text.len()/2;
        while !text.is_char_boundary(end){end-=1;}
        result[key]=json!(&text[..end]);result["truncated"]=json!(true);
    }
    let truncated=result["truncated"]==true || result["outputTruncated"]==true;
    let outcome=if status=="rejected" {"rejected"} else if status=="stopped" {"stopped"}
        else if result["timedOut"]==true {"timeout"} else if status=="failed" {"failed"}
        else if truncated {"truncated"} else {"success"};
    let read_only=matches!(tool,"list_directory"|"read_file"|"read_files"|"read_tool_result"|"load_tool_group"|"search_files"|"load_skill"|"read_skill_file");
    let advice=match outcome {
        _ if result["testSummary"]["verdict"]=="failed"=>"测试报告包含失败，不能宣布通过。下一步用read_files或read_file(anchor)读取失败对应的实现和测试，再做有证据的修复；不要长篇猜测或只改断言。已有diagnostics时不要重复翻阅整份日志，缺证据才补读；修复后完整重测。",
        _ if result["unchanged"]==true=>"目标内容已一致，无需写入；没有新增变更，不要再次提交相同修改。",
        "success" if tool=="run_command"=>"命令退出成功不等于测试全部通过；核对实际测试数量、失败/跳过、输出是否完整。仅以真实验收结果总结，不要仅因日志管道退出0宣布通过。",
        "rejected"=>"用户已拒绝，不要再次请求相同操作。",
        "timeout"|"stopped"=>"先核实当前状态；停止或超时不保证操作未发生，不要自动重复执行。",
        "failed" if result["notExecuted"]==true=>"参数校验或预览失败，操作未执行；按错误字段修正参数，不必核查不存在的部分执行。",
        "failed" if read_only=>"检查错误与参数，必要时缩小范围或修正请求；不要原样循环重试。",
        "failed"=>"操作可能部分完成；先核实文件、命令或外部系统状态，再决定下一步，不要盲目重试。",
        "truncated"=>"输出不完整，不代表操作失败；按需分页读取或缩小查询范围，不要仅为补齐输出而重复有副作用的操作。",
        _=>"根据实际结果继续，不要把工具调用成功等同于整个任务完成。",
    };
    result["keeperResult"]=json!({"version":1,"status":status,"outcome":outcome,"truncated":truncated,"automaticRetry":false,"guidance":advice});
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test] fn validation_failure_is_not_partial_execution(){let mut v=json!({"error":"bad field","notExecuted":true});annotate("apply_patch",&mut v,"failed");assert!(v["keeperResult"]["guidance"].as_str().unwrap().contains("操作未执行"));}
    #[test] fn timeout_is_not_safe_to_retry() {let mut v=json!({"timedOut":true,"exitCode":null,"stdout":"partial"});annotate("run_command",&mut v,"failed");assert_eq!(v["keeperResult"]["outcome"],"timeout");assert_eq!(v["keeperResult"]["automaticRetry"],false);assert_eq!(v["stdout"],"partial");}
    #[test] fn truncation_is_success_with_incomplete_output() {for field in ["truncated","outputTruncated"] {let mut v=json!({});v[field]=json!(true);annotate("read_file",&mut v,"succeeded");assert_eq!(v["keeperResult"]["outcome"],"truncated");assert_eq!(v["keeperResult"]["status"],"succeeded");}}
    #[test] fn failed_and_rejected_are_distinct() {for status in ["failed","rejected","stopped"] {let mut v=json!({"error":"fixture"});annotate("external_tool",&mut v,status);assert_eq!(v["keeperResult"]["outcome"],status);assert_eq!(v["error"],"fixture");}}
    #[test] fn metadata_is_owned_and_does_not_remove_images() {let mut v=json!({"keeperResult":{"automaticRetry":true},"mcpImages":[{"sha256":"fixture"}]});annotate("mcp_tool",&mut v,"succeeded");assert_eq!(v["keeperResult"]["automaticRetry"],false);assert_eq!(v["mcpImages"][0]["sha256"],"fixture");}
    #[test] fn oversized_text_is_utf8_safe_and_explicit() {let mut v=json!({"output":"中文\n".repeat(30000),"mcpImages":[{"sha256":"keep"}]});annotate("mcp_tool",&mut v,"succeeded");assert!(v.to_string().len()<48000);assert_eq!(v["keeperResult"]["truncated"],true);assert_eq!(v["mcpImages"][0]["sha256"],"keep");}
    #[test] fn scalar_payloads_remain_available() {let mut v=json!([1,2]);annotate("tool",&mut v,"succeeded");assert_eq!(v["output"],json!([1,2]));}
}

#[cfg(test)]
mod artifact_projection_tests {
    use super::*;
    #[test]
    fn source_count_is_not_the_visible_preview_count() {
        let source=json!({"path":"large.py","totalLines":160,"startLine":1,"startColumn":1,"hasMore":false,"lines":(0..160).map(|n|json!({"line":n+1,"text":format!("# SAMPLE {n}: {}","x".repeat(80))})).collect::<Vec<_>>(),"resultArtifact":{"resultId":"snapshot"}});
        let small=for_model("read_file",&source);
        assert_eq!(small["readExtent"]["sourceTotalLines"],160);
        assert_eq!(small["readExtent"]["capturedLines"],160);
        assert!(small["readExtent"]["visibleLines"].as_u64().unwrap()<160);
        assert_eq!(small["readExtent"]["wholeFileVisible"],false);
        assert_eq!(source["lines"].as_array().unwrap().len(),160);
    }
    #[test]
    fn passing_tests_keep_counts_but_do_not_certify_coverage() {
        let source=json!({"stdout":"repeated logs","testSummary":{"verdict":"passed","total":1},"testLogs":[{"path":"saved.log"}]});
        let small=for_model("run_tests",&source);
        assert_eq!(small["testSummary"]["total"],1);
        assert!(small.get("stdout").is_none());
        assert!(small["verificationScope"].as_str().unwrap().contains("未度量全部需求覆盖"));
        assert_eq!(source["stdout"],"repeated logs");
    }
    #[test]
    fn snapshot_size_cannot_be_mistaken_for_original_stream_or_visible_text() {
        let source=json!({"stdout":"中".repeat(2000),"sourceStreamBytes":{"stdout":6000,"stderr":0},"resultArtifact":{"bytes":12345,"resultId":"saved"}});
        let preview=for_model("run_command",&source);
        assert!(preview["resultArtifact"].get("bytes").is_none());
        assert_eq!(preview["resultArtifact"]["snapshotJsonBytes"],12345);
        assert_eq!(preview["sourceStreamBytes"]["stdout"],6000);
        assert_eq!(preview["previewTextUtf8Bytes"]["stdout"],preview["stdout"].as_str().unwrap().len());
        assert!(preview["previewTextUtf8Bytes"]["stdout"].as_u64().unwrap()<6000);
        assert_eq!(source["resultArtifact"]["bytes"],12345);
    }
    #[test]
    fn large_commands_keep_failure_facts_and_middle_diagnostics() {
        let v=json!({"stdout":"noise".repeat(20000),"stderr":"bad","exitCode":7,"testSummary":{"verdict":"failed","total":3,"failures":1,"diagnostics":[{"message":"important","sourceLine":"raise ValueError()"}]},"commandDiagnostics":{"stderr":[{"text":"ERROR middle"}]},"resultArtifact":{"resultId":"opaque"},"keeperResult":{"status":"failed","outcome":"failed"}});
        let small=for_model("run_command",&v);assert!(small.to_string().len()<10000);assert_eq!(small["exitCode"],7);assert_eq!(small["testSummary"]["verdict"],"failed");assert_eq!(small["commandDiagnostics"]["stderr"][0]["text"],"ERROR middle");assert_eq!(v["stdout"].as_str().unwrap().len(),100000);
    }
    #[test]
    fn batch_previews_never_corrupt_hashes_or_continuation_arguments() {
        let hash="a".repeat(64);let next=json!({"path":"src/long.rs","expectedSha256":hash,"startLine":201});
        let v=json!({"results":[{"path":"src/long.rs","status":"succeeded","result":{"sha256":hash,"lines":[{"line":1,"text":"code".repeat(5000)}],"nextRead":next}}],"resultArtifact":{"resultId":"opaque"}});
        let small=for_model("read_files",&v);assert_eq!(small["results"][0]["result"]["sha256"],hash);assert_eq!(small["results"][0]["result"]["nextRead"],next);assert!(small["results"][0]["result"]["text"].as_str().unwrap().len()<5000);
    }
    #[test]
    fn storage_failure_is_explicit_without_fake_result_reference() {
        let v=json!({"stdout":"x".repeat(50000),"exitCode":1,"artifactError":"disk full","captureTruncated":true,"keeperResult":{"status":"failed"}});
        let small=for_model("run_command",&v);assert_eq!(small["artifactError"],"disk full");assert!(small["resultArtifact"].is_null());assert_eq!(small["exitCode"],1);
    }
}

/// Model-facing projection only; full approved records stay in SQLite.
pub(crate) fn for_model(tool:&str,value:&Value)->Value {
    let mut result=value.clone();
    if tool=="read_file" {if let Some(lines)=value["lines"].as_array(){
        let text=lines.iter().filter_map(|v|v["text"].as_str()).collect::<Vec<_>>().join("\n");
        if let Some(object)=result.as_object_mut(){object.remove("lines");object.insert("text".into(),json!(text));object.insert("returnedLines".into(),json!(lines.len()));}
    }}
    if tool=="read_file" && value["hasMore"]==true && value["truncated"]==false {result["readWindow"]=json!("所请求范围已完整返回；文件还有后续。仅当任务需要未读部分时使用nextRead，不必为读完整个文件继续翻页。");}
    if tool=="read_files" {if let Some(items)=result["results"].as_array_mut(){for item in items {if item["status"]=="succeeded"{item["result"]=for_model("read_file",&item["result"]);}}}}
    if tool=="update_plan" && value.get("error").is_none(){
        return json!({"saved":true,"unchanged":value["unchanged"],"nextAction":value["nextAction"],"stepCount":value["plan"].as_array().map(Vec::len).unwrap_or(0),"acceptanceCount":value["acceptance"].as_array().map(Vec::len).unwrap_or(0),"keeperResult":value["keeperResult"]});
    }
    if let Some(meta)=result["keeperResult"].as_object_mut(){if meta.get("outcome").and_then(Value::as_str)==Some("success"){meta.remove("guidance");}}
    if tool=="run_tests" && (value["testSummary"]["verdict"]=="passed" || value["testSummary"]["diagnostics"].as_array().is_some_and(|v|!v.is_empty())) && value["testLogs"].as_array().is_some_and(|v|!v.is_empty()) {
        // SQLite and bounded disk logs retain the original output. Only replace
        // repetitive model-facing streams when diagnostic evidence is available.
        if let Some(object)=result.as_object_mut(){object.remove("stdout");object.remove("stderr");}
        result["outputPresentation"]=json!(if value["testSummary"]["verdict"]=="passed"{"已运行用例通过；日志见 testLogs。未度量全部需求覆盖，源码无变化时不重复测试。"}else{"异常按位置归并，原始输出保留在 testLogs；diagnostics 是日志摘录，不是根因结论。结合相关源码修复后重测。"});
    }
    if tool=="run_tests" {result["verificationScope"]=json!("仅证明本轮已运行用例的结果；未度量全部需求覆盖，不能把计划验收状态当测试证明");}
    if tool=="read_file" {set_read_extent(&mut result);}
    for field in ["processCleanup","pipelineFailureMode","testVerdict"] {result.as_object_mut().map(|v|v.remove(field));}
    if value["resultArtifact"].is_object() || value.get("artifactError").is_some() {
        return artifact_projection(tool, &result);
    }
    result
}

fn set_read_extent(v:&mut Value){
    let shown=v["text"].as_str().map(|s|s.lines().count()).unwrap_or(0);
    let total=v["totalLines"].as_u64();
    let complete=v["startLine"].as_u64().unwrap_or(1)==1 && v["startColumn"].as_u64().unwrap_or(1)==1 && v["hasMore"]!=true && v["textPreviewOnly"]!=true && total==Some(shown as u64);
    v["readExtent"]=json!({"sourceTotalLines":total,"capturedLines":v["returnedLines"],"visibleLines":shown,"wholeFileVisible":complete,"statisticsScope":"数量仅指行；局部正文不能证明完整文件的注释/记录总量"});
}

/// Typed, deterministic previews. They never certify goal completion or replace
/// the source status. Omitted data remains accessible by immutable result ID.
fn artifact_projection(tool:&str,value:&Value)->Value {
    fn bounded(value:&Value, bytes:usize)->Value {
        if value.to_string().len()<=bytes {return value.clone();}
        match value {
            Value::String(s)=>{let end=s.floor_char_boundary(bytes.min(s.len()));json!(format!("{}\n[预览省略；按结果 ID 读取原文]",&s[..end]))},
            Value::Array(items)=>json!(items.iter().take(4).map(|v|bounded(v,(bytes/4).max(64))).collect::<Vec<_>>()),
            Value::Object(fields)=>{let mut output=serde_json::Map::new();for (k,v) in fields.iter().filter(|(k,_)|k.len()<=128).take(16){output.insert(k.clone(),bounded(v,(bytes/fields.len().min(16).max(1)).max(64)));}Value::Object(output)},
            _=>value.clone()
        }
    }
    let mut reference=value["resultArtifact"].clone();
    if let Some(o)=reference.as_object_mut(){o.remove("fields");o.remove("notice");if let Some(bytes)=o.remove("bytes"){o.insert("snapshotJsonBytes".into(),bytes);}if let Some(args)=o.get_mut("readArgs").and_then(Value::as_object_mut){args.remove("expectedSha256");args.insert("maxChars".into(),json!(2048));}}
    let mut out=json!({"resultArtifact":reference,"detailsOmitted":true,"contentIsData":true});
    // Keep factual execution and recovery fields independent of bulky payloads.
    for key in ["rootId","computedStatistics","datasetSummary","catalogNotice","missingDataNotice","observedAnnualCandidates","capabilitySuggestions","error","notExecuted","applied","unchanged","path","sha256","previousSha256","bytes","created","exitCode","timedOut","stopped","outputTruncated","captureTruncated","artifactError","stdoutOmittedBytes","stderrOmittedBytes","testId","testLogs","testLogError","verificationScope","keeperResult","hasMore","nextRead","nextList","requestedRangeComplete","startLine","startColumn","returnedLines","totalLines","sourceFileBytes","sourceStreamBytes","partialFailure","failedFiles","completedFiles","requestedFiles","deferred","deferredReason","mcpImages","testFingerprint","reused","executed"] {
        if let Some(v)=value.get(key){out[key]=if matches!(key,"datasetSummary"|"observedAnnualCandidates"){v.as_array().map(|a|json!(a.iter().take(8).map(|r|bounded(r,512)).collect::<Vec<_>>())).unwrap_or_else(||bounded(v,2048))}else if matches!(key,"path"|"sha256"|"previousSha256"|"nextRead"|"nextList"|"deferred") && matches!(tool,"read_file"|"read_files"|"search_files"|"list_directory"|"write_file"|"apply_patch"){v.clone()}else{bounded(v,2048)};}
    }
    if matches!(tool,"run_command"|"run_tests") && value["testSummary"].is_object(){
        let mut summary=value["testSummary"].clone();let already_partial=summary["diagnosticsPartial"]==true;
        if let Some(items)=summary["diagnostics"].as_array_mut(){let partial=already_partial||items.len()>4;items.truncate(4);for item in items.iter_mut(){if let Some(o)=item.as_object_mut(){o.remove("frames");}for key in ["message","sourceLine","location"]{if let Some(v)=item.get(key){item[key]=bounded(v,1024);}}}summary["diagnosticsPartial"]=json!(partial);}
        out["testSummary"]=summary;
    }
    if value["mcpImages"].is_array(){out["mcpImages"]=value["mcpImages"].clone();}
    match tool {
        "run_command"|"run_tests"=>{
            for key in ["stdout","stderr","commandDiagnostics"] {if let Some(v)=value.get(key){out[key]=bounded(v,1536);}}
        },
        "read_file"=>{if let Some(v)=value.get("text"){out["text"]=v.as_str().map(|s|json!(&s[..s.floor_char_boundary(4096.min(s.len()))])).unwrap_or_else(||bounded(v,4096));}out["textPreviewOnly"]=json!(true);set_read_extent(&mut out);},
        "read_files"=>{if let Some(items)=value["results"].as_array(){let allowance=(4096/items.len().max(1)).max(256);out["results"]=json!(items.iter().map(|item|{let mut row=item.clone();if let Some(text)=item["result"].get("text"){row["result"]["text"]=text.as_str().map(|s|json!(&s[..s.floor_char_boundary(allowance.min(s.len()))])).unwrap_or_else(||bounded(text,allowance));row["result"]["textPreviewOnly"]=json!(true);set_read_extent(&mut row["result"]);}row}).collect::<Vec<_>>());}},
        "search_files"=>{for key in ["query","mode","truncationReasons","scannedFiles","maxResults"]{if let Some(v)=value.get(key){out[key]=v.clone();}}if let Some(items)=value["matches"].as_array(){out["returnedMatchCount"]=json!(items.len().min(3));out["capturedMatchCount"]=json!(items.len());out["matches"]=json!(items.iter().take(3).map(|hit|{let mut hit=hit.clone();if let Some(text)=hit.get("text"){hit["text"]=bounded(text,512);}if let Some(context)=hit["context"].as_array_mut(){context.truncate(2);for line in context{if let Some(text)=line.get("text"){line["text"]=bounded(text,512);}}}hit}).collect::<Vec<_>>());}},
        "list_directory"=>{out["totalEntries"]=value["totalEntries"].clone();out["entries"]=value["entries"].as_array().map(|items|json!(items.iter().take(12).collect::<Vec<_>>())).unwrap_or(Value::Null);},
        _=>{let keys=value.as_object().map(|o|o.keys().filter(|k|k.len()<=128&&!matches!(k.as_str(),"resultArtifact"|"keeperResult")).take(16).cloned().collect::<Vec<_>>()).unwrap_or_default();out["fieldCount"]=json!(value.as_object().map_or(0,|o|o.len()));out["availableFields"]=json!(keys);out["preview"]=bounded(value,3072);}
    }
    let mut sizes=serde_json::Map::new();
    for key in ["stdout","stderr","text"] {if let Some(text)=out[key].as_str(){sizes.insert(key.into(),json!(text.len()));}}
    if !sizes.is_empty(){out["previewTextUtf8Bytes"]=json!(sizes);}
    out
}

#[cfg(test)] mod projection_tests {
 use super::*;
 #[test] fn plan_response_does_not_echo_readonly_fields(){let source=json!({"plan":[{"step":"x","status":"pending"}],"acceptance":[{"modelReported":true}],"modelReported":true});let small=for_model("update_plan",&source);assert_eq!(small["stepCount"],1);assert!(small.get("modelReported").is_none());assert!(small.get("acceptance").is_none());assert!(source["modelReported"]==true);}
}

#[cfg(test)] mod diagnostic_projection_tests {
 use super::*;
 #[test] fn test_streams_are_only_compacted_with_retrievable_diagnostics(){
  let mut source=json!({"stdout":"original","stderr":"repeated trace","testSummary":{"diagnostics":[{"exception":"TypeError"}]}});
  assert_eq!(for_model("run_tests",&source)["stderr"],"repeated trace");
  source["testLogs"]=json!([{"path":"keeper-test-fixture-stderr.log"}]);
  let small=for_model("run_tests",&source);
  assert!(small.get("stderr").is_none());assert_eq!(source["stderr"],"repeated trace");
  assert_eq!(small["testSummary"]["diagnostics"][0]["exception"],"TypeError");
  assert_eq!(for_model("run_command",&source)["stderr"],"repeated trace");
 }
}

#[cfg(test)] mod read_projection_tests {
 use super::*;
 #[test]fn readable_text_preserves_hash_pagination_and_original_records(){let original=json!({"path":"x","sha256":"hash","startLine":5,"lines":[{"line":5,"text":"中文\\n"},{"line":6,"text":"  code"}],"nextRead":{"startLine":7}});let v=for_model("read_file",&original);assert_eq!(v["text"],"中文\\n\n  code");assert_eq!(v["sha256"],"hash");assert_eq!(v["nextRead"]["startLine"],7);assert!(v.get("lines").is_none());assert!(original["lines"].is_array());}
}

/// Hints only: never skip a fresh filesystem read or omit its evidence.
pub(crate) fn read_reuse(tool:&str,result:&mut Value,history:&[(String,Value)]) {
    fn collect<'a>(tool:&str,value:&'a Value,out:&mut Vec<&'a Value>) {
        if tool=="read_file" && value["sha256"].as_str().is_some(){out.push(value);}
        if tool=="read_files" {if let Some(items)=value["results"].as_array(){for item in items {if item["status"]=="succeeded"{collect("read_file",&item["result"],out);}}}}
    }
    fn hint(value:&mut Value,previous:&[&Value]) {
        // Long-line fragments use column offsets: do not mistake fragments for full lines.
        if value["startColumn"].as_u64().unwrap_or(1)!=1 {return;}
        let Some(rows)=value["lines"].as_array() else{return;};
        if rows.is_empty(){return;}
        let mut seen=std::collections::BTreeSet::new();
        let same_reads=previous.iter().filter(|old|old["path"]==value["path"] && old["sha256"]==value["sha256"]).count();
        for old in previous {
            if old["path"]!=value["path"] || old["sha256"]!=value["sha256"] || old["startColumn"].as_u64().unwrap_or(1)!=1 {continue;}
            if let Some(old_rows)=old["lines"].as_array(){for row in rows {if old_rows.contains(row){if let Some(line)=row["line"].as_u64(){seen.insert(line);}}}}
        }
        if !seen.is_empty() || same_reads>=2 {value["readReuse"]=json!({"sameVersion":true,"previousReadCount":same_reads,"previouslyReturnedLines":seen.len(),"returnedLines":rows.len(),"allReturnedBefore":seen.len()==rows.len(),"guidance":"同版本读取历史见计数；正文仍保留。连续小窗口读取会耗尽轮次；若缺上下文，一次读取相关完整函数（例如80–160行）或批量读取实现与测试，避免每次只翻10行。若已有足够上下文，直接形成修复，不要反复定位；缺失相关函数时一次补读完整片段。上下文压缩后可按需重读。"});}
    }
    let mut previous=Vec::new();for (name,value) in history {collect(name,value,&mut previous);}
    if tool=="read_file" {hint(result,&previous);}
    if tool=="read_files" {if let Some(items)=result["results"].as_array_mut(){for item in items {if item["status"]=="succeeded"{hint(&mut item["result"],&previous);}}}}
}
#[cfg(test)]mod reuse_tests {
 use super::*;
 #[test]fn only_identical_version_and_lines_are_reused_without_hiding_text(){
  let original=json!({"path":"a","sha256":"v1","startColumn":1,"lines":[{"line":1,"text":"a"},{"line":2,"text":"b"}]});
  let history=vec![("read_files".into(),json!({"results":[{"status":"succeeded","result":original.clone()}]}))];
  let mut current=original.clone();read_reuse("read_file",&mut current,&history);assert_eq!(current["readReuse"]["allReturnedBefore"],true);assert_eq!(current["lines"],original["lines"]);
  for delta in [json!({"sha256":"v2"}),json!({"path":"other"}),json!({"startColumn":2})] {let mut v=original.clone();v.as_object_mut().unwrap().extend(delta.as_object().unwrap().clone());read_reuse("read_file",&mut v,&history);assert!(v.get("readReuse").is_none());}
  let mut partial=original.clone();partial["lines"][1]=json!({"line":3,"text":"c"});read_reuse("read_file",&mut partial,&history);assert_eq!(partial["readReuse"]["previouslyReturnedLines"],1);assert_eq!(partial["readReuse"]["allReturnedBefore"],false);
 }
}

#[cfg(test)] mod requested_range_tests {
 use super::*;
 #[test]fn range_completion_is_not_output_truncation(){
  let mut v=json!({"lines":[{"line":1,"text":"a"}],"hasMore":true,"truncated":false,"requestedRangeComplete":true,"nextRead":{"startLine":2}});
  annotate("read_file",&mut v,"succeeded");assert_eq!(v["keeperResult"]["outcome"],"success");
  let p=for_model("read_file",&v);assert!(p["readWindow"].as_str().unwrap().contains("不必"));assert_eq!(p["nextRead"]["startLine"],2);
  v["truncated"]=json!(true);annotate("read_file",&mut v,"succeeded");assert_eq!(v["keeperResult"]["outcome"],"truncated");assert!(for_model("read_file",&v).get("readWindow").is_none());
 }
}

#[cfg(test)] mod fragmented_read_tests {
 use super::*;
 #[test] fn disjoint_small_reads_get_hint_without_hiding_fresh_content() {
  let row=|n|json!({"path":"a","sha256":"v1","lines":[{"line":n,"text":"code"}]});
  let history=vec![("read_file".into(),row(1)),("read_file".into(),row(2))];
  let mut v=row(3);read_reuse("read_file",&mut v,&history);
  assert_eq!(v["readReuse"]["previousReadCount"],2);
  assert_eq!(v["readReuse"]["allReturnedBefore"],false);
  assert_eq!(v["lines"][0]["text"],"code");
  let mut changed=row(3);changed["sha256"]=json!("v2");read_reuse("read_file",&mut changed,&history);
  assert!(changed.get("readReuse").is_none());
 }
}

#[cfg(test)]
mod catalog_projection_tests{
    use super::*;
    #[test]fn compact_catalog_and_missing_data_guidance_survive_artifact_projection(){
        let id="0123456789abcdef0123456789abcdef";
        let value=json!({"output":"大结果".repeat(20000),"resultArtifact":{"resultId":"fixture","readArgs":{}},"datasetSummary":[{"datasetId":id,"rootId":id,"indicatorId":id,"name":"国内生产总值（亿元）","frequency":"YY"}],"missingDataNotice":"缺失不代表未发布"});
        let projected=for_model("mcp_fixture",&value);
        assert_eq!(projected["datasetSummary"][0]["rootId"],id);
        assert_eq!(projected["missingDataNotice"],"缺失不代表未发布");
        assert!(projected.to_string().len()<8192);
    }
}
