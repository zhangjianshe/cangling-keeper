//! Per-generation no-progress detection. Tool IDs and prose are not progress.
use serde_json::Value;
use sha2::{Digest, Sha256};

#[derive(Default)]
pub(super) struct LoopGuard {
    recent: std::collections::VecDeque<[u8; 32]>,
}
impl LoopGuard {
    /// Compare ordered batches, retaining only the last six result hashes.
    /// Three equal batches or three equal two-batch cycles indicate no progress.
    pub(super) fn observe(&mut self, batch: &Value) -> Result<(), String> {
        let fingerprint: [u8; 32] = Sha256::digest(batch.to_string().as_bytes()).into();
        if self.recent.len() == 6 { self.recent.pop_front(); }
        self.recent.push_back(fingerprint);
        for period in [1, 2] {
            let count = period * 3;
            if self.recent.len() < count { continue; }
            let start = self.recent.len() - count;
            if (period..count).all(|i| self.recent[start+i] == self.recent[start+i%period]) {
                let detail = if period == 1 { "连续 3 轮调用相同工具且结果未变化" }
                    else { "连续 6 轮重复相同的双步骤工具循环且结果未变化" };
                return Err(format!("Agent {detail}，已停止无进展循环；已生成内容和执行记录已保留。请调整任务或检查工具结果后重试。"));
            }
        }
        Ok(())
    }
}

pub(super) fn canonical(text: &str) -> Value {
    serde_json::from_str(text).unwrap_or_else(|_| Value::String(text.into()))
}

/// Advisory reuse metadata does not represent filesystem progress.
pub(super) fn result(tool:&str,text:&str)->Value {
    let mut value=canonical(text);
    if let Some(v)=value.as_object_mut(){v.remove("resultArtifact");}
    if tool=="read_file" {if let Some(v)=value.as_object_mut(){v.remove("readReuse");}}
    if tool=="read_files" {if let Some(items)=value["results"].as_array_mut(){for item in items {if let Some(v)=item["result"].as_object_mut(){v.remove("readReuse");}}}}
    if matches!(tool,"run_tests"|"run_command") {
        if let Some(object)=value.as_object_mut(){object.remove("repeatTestHint");}
        // Each test run creates fresh log filenames; those are receipts, not
        // progress. Keep byte counts/truncation and all diagnostic contents.
        if let Some(logs)=value["testLogs"].as_array_mut(){for log in logs {if let Some(object)=log.as_object_mut(){object.remove("path");}}}
    }
    value
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    #[test]
    fn fresh_log_receipts_and_retry_hints_do_not_hide_identical_test_results() {
        let mut guard=LoopGuard::default();
        for i in 0..3 {
            let v=json!({"testId":"unittest:tests:test*.py","testSummary":{"verdict":"failed","diagnostics":[{"exception":"TypeError"}]},"testLogs":[{"path":format!("keeper-test-{i}-stderr.log"),"bytes":123,"truncated":false}],"repeatTestHint":{"previousFailures":i}});
            assert_eq!(guard.observe(&json!([["run_tests",{},result("run_tests",&v.to_string())]])).is_err(),i==2);
        }
        assert_ne!(result("run_tests",r#"{"testSummary":{"verdict":"failed"}}"#),result("run_tests",r#"{"testSummary":{"verdict":"passed"}}"#));
        assert!(result("mcp_external",r#"{"testLogs":[{"path":"external data"}]}"#)["testLogs"][0].get("path").is_some());
    }
    #[test]
    fn read_advice_does_not_reset_no_progress_guard(){
        let mut guard=LoopGuard::default();
        for i in 0..3 {let mut v=json!({"text":"same","sha256":"v1"});if i>0{v["readReuse"]=json!({"allReturnedBefore":true});}let r=guard.observe(&json!([["read_file",{},result("read_file",&v.to_string())]]));assert_eq!(r.is_err(),i==2);}
        assert_ne!(result("read_file",r#"{"sha256":"v1"}"#),result("read_file",r#"{"sha256":"v2"}"#));
        assert!(result("run_command",r#"{"readReuse":"real output"}"#).get("readReuse").is_some());
    }
    #[test]
    fn identical_results_stop_on_third_round() {
        let mut guard=LoopGuard::default();let batch=json!([["read_file",canonical(r#"{"path":"a"}"#),{"text":"same"}]]);
        assert!(guard.observe(&batch).is_ok());assert!(guard.observe(&batch).is_ok());assert!(guard.observe(&batch).unwrap_err().contains("无进展"));
    }
    #[test]
    fn changed_result_or_arguments_reset_streak() {
        let mut guard=LoopGuard::default();
        for batch in [json!([1]),json!([1]),json!([2]),json!([2]),json!([3]),json!([3])] {assert!(guard.observe(&batch).is_ok());}
    }
    #[test]
    fn alternating_cycle_stops_after_three_complete_repetitions() {
        let mut guard=LoopGuard::default();
        for value in [1,2,1,2,1] {assert!(guard.observe(&json!([value])).is_ok());}
        assert!(guard.observe(&json!([2])).unwrap_err().contains("双步骤"));
        assert_eq!(guard.recent.len(),6);
    }
    #[test]
    fn changed_cycle_and_batch_order_do_not_count_as_repetition() {
        let mut guard=LoopGuard::default();
        for value in [1,2,1,2,3,2,1,2,1] {assert!(guard.observe(&json!([value])).is_ok());}
        for i in 0..30 {assert!(guard.observe(&json!([i,i+1])).is_ok());assert!(guard.recent.len()<=6);}
        let mut guard=LoopGuard::default();
        for value in [json!([1,2]),json!([1,2]),json!([2,1]),json!([1,2]),json!([2,1])] {assert!(guard.observe(&value).is_ok());}
    }
    #[test]
    fn json_spacing_and_key_order_do_not_bypass_guard() {
        assert_eq!(canonical(r#"{"b":2,"a":1}"#),canonical(r#"{ "a": 1, "b": 2 }"#));
        assert_eq!(canonical("plain output"),json!("plain output"));
    }
    #[test]
    fn new_generation_has_independent_budget() {
        for _ in 0..2 {let mut guard=LoopGuard::default();assert!(guard.observe(&json!([1])).is_ok());assert!(guard.observe(&json!([1])).is_ok());}
    }
}

/// A refusal applies to the exact tool and normalized JSON arguments within
/// this generation. It cannot be bypassed merely by changing a tool-call ID.
#[derive(Default)]
pub(super) struct RefusalGuard {
    rejected: std::collections::HashSet<[u8; 32]>,
}
impl RefusalGuard {
    fn key(name: &str, arguments: &str) -> [u8; 32] {
        Sha256::digest(serde_json::json!([name, canonical(arguments)]).to_string().as_bytes()).into()
    }
    pub(super) fn check(&self, name: &str, arguments: &str) -> Result<(), String> {
        if self.rejected.contains(&Self::key(name, arguments)) {
            Err("模型再次提出本轮已被你拒绝的相同操作，任务已停止；未再次请求批准或执行该操作。若希望重新尝试，请发送新的消息。".into())
        } else { Ok(()) }
    }
    pub(super) fn observe(&mut self, name: &str, arguments: &str, content: &str) {
        if serde_json::from_str::<Value>(content).ok().is_some_and(|v| v["keeperResult"]["outcome"] == "rejected") {
            self.rejected.insert(Self::key(name, arguments));
        }
    }
}
#[cfg(test)]
mod refusal_tests {
    use super::*;
    #[test]
    fn rejected_arguments_cannot_be_reordered_to_retry() {
        let mut guard=RefusalGuard::default();
        guard.observe("write_file",r#"{"path":"a","content":"b"}"#,r#"{"keeperResult":{"outcome":"rejected"}}"#);
        assert!(guard.check("write_file",r#"{ "content":"b", "path":"a" }"#).is_err());
        assert!(guard.check("write_file",r#"{"path":"c","content":"b"}"#).is_ok());
        assert!(guard.check("read_file",r#"{"path":"a","content":"b"}"#).is_ok());
        assert!(RefusalGuard::default().check("write_file",r#"{"path":"a","content":"b"}"#).is_ok());
    }
    #[test]
    fn failures_and_external_text_are_not_user_refusals() {
        let mut guard=RefusalGuard::default();
        for content in ["invalid",r#"{"rejected":true}"#,r#"{"keeperResult":{"outcome":"failed"}}"#] {
            guard.observe("run_command","{}",content);
        }
        assert!(guard.check("run_command","{}").is_ok());
    }
}

/// Conservative prose-loop detector; never inspect tool arguments or code blocks.
pub(super) fn repeated_prose(text: &str) -> bool {
    if text.len()<1200 || text.contains("```") || text.contains("~~~") {return false;}
    let parts:Vec<_>=text.split("\n\n").collect();
    let complete=&parts[..parts.len().saturating_sub(1)];
    let recent=&complete[complete.len().saturating_sub(12)..];
    recent.iter().any(|p| {
        let p=p.trim();
        p.chars().count()>=60 && !p.starts_with(['>','|']) && recent.iter().filter(|q|q.trim()==p).count()>=3
    })
}
#[cfg(test)] mod prose_tests {
 use super::*;
 #[test] fn stops_repeated_long_prose_but_not_code_quotes_or_short_lists(){
  let p="这是一个反复出现且没有新增证据的分析段落。".repeat(8);
  assert!(repeated_prose(&format!("{p}\n\n{p}\n\n{p}\n\n")));
  assert!(!repeated_prose(&format!("```text\n{p}\n\n{p}\n\n{p}\n\n```")));
  assert!(!repeated_prose(&format!(">{p}\n\n>{p}\n\n>{p}\n\n")));
  assert!(!repeated_prose(&"OK\n\n".repeat(500)));
  assert!(!repeated_prose(&(0..30).map(|i|format!("{i}{p}\n\n")).collect::<String>()));
 }
}

/// A changing sequence of previously read, unchanged windows can evade exact
/// batch-cycle detection. Give one explicit chance to recover before stopping.
#[derive(Default)]
pub(super) struct ReadStallGuard {
    seen: std::collections::VecDeque<[u8;32]>,
    stale_rounds:usize,
    warned:bool,
    last_test:Option<[u8;32]>,
}
impl ReadStallGuard {
    fn fingerprint(value:&Value)->[u8;32]{Sha256::digest(value.to_string().as_bytes()).into()}
    fn remember(&mut self,result:&Value)->bool {
        let path=result["path"].as_str().unwrap_or("").trim_start_matches("./");
        // Compare source lines, not whole windows: splitting an already-read
        // file into different overlapping ranges is not new evidence.
        let start=result["startLine"].as_u64().unwrap_or(1);
        let column=result["startColumn"].as_u64().unwrap_or(1);
        let mut keys=Vec::new();
        if let Some(text)=result["text"].as_str(){
            for (i,line) in text.split('\n').enumerate(){keys.push(Self::fingerprint(&serde_json::json!([path,result["sha256"],start+i as u64,if i==0{column}else{1},line])));}
        }else if let Some(lines)=result["lines"].as_array(){
            for (i,line) in lines.iter().enumerate(){keys.push(Self::fingerprint(&serde_json::json!([path,result["sha256"],line["line"].as_u64().unwrap_or(start+i as u64),if i==0{column}else{1},line["text"]])));}
        }else{keys.push(Self::fingerprint(&serde_json::json!([path,result["sha256"],start,column,result])));}
        let mut novel=false;
        for key in keys {if !self.seen.contains(&key){
            if self.seen.len()==4096{self.seen.pop_front();}
            self.seen.push_back(key);novel=true;
        }}
        novel
    }
    pub(super) fn observe(&mut self,batch:&Value)->Result<bool,String>{
        let mut reads=0;let mut novel=false;let mut progress=false;
        for call in batch.as_array().into_iter().flatten(){
            let tool=call[0].as_str().unwrap_or("");let value=&call[2];
            if value["applied"]==true {progress=true;}
            if matches!(tool,"run_tests"|"run_command") && value.get("testSummary").is_some(){
                let key=Self::fingerprint(&serde_json::json!([value["exitCode"],value["testSummary"]]));
                if self.last_test!=Some(key){progress=true;self.last_test=Some(key);}
            }
            if tool=="read_file" && value["keeperResult"]["status"]=="succeeded" {reads+=1;novel|=self.remember(value);}
            if tool=="read_files" {for item in value["results"].as_array().into_iter().flatten(){
                if item["status"]=="succeeded" {reads+=1;novel|=self.remember(&item["result"]);}
            }}
        }
        // Progress resets the recovery allowance, not knowledge of unchanged
        // source. A changed file version is already a different fingerprint.
        if progress{self.stale_rounds=0;self.warned=false;return Ok(false)}
        if novel{self.stale_rounds=0;return Ok(false)}
        if reads==0{return Ok(false)}
        self.stale_rounds+=1;
        if self.stale_rounds<6{return Ok(false)}
        self.stale_rounds=0;
        if self.warned{return Err("连续重复读取已读的相同文件版本和范围，恢复提示后仍无新证据或修改，已停止无进展循环。".into())}
        self.warned=true;Ok(true)
    }
}
#[cfg(test)] mod read_stall_tests{
 use super::*;use serde_json::json;
 fn read(path:&str,line:u64)->Value{json!(["read_file",{}, {"path":path,"sha256":"same","startLine":line,"text":"source","keeperResult":{"status":"succeeded"}}])}
 #[test] fn varied_repeated_reads_get_one_recovery_then_stop(){
  let mut g=ReadStallGuard::default();for p in ["a","b","c"]{assert!(!g.observe(&json!([read(p,1)])).unwrap());}
  for i in 0..5{assert!(!g.observe(&json!([read(["a","b","c"][i%3],1)])).unwrap());}
  assert!(g.observe(&json!([read("c",1)])).unwrap());
  for _ in 0..5{assert!(!g.observe(&json!([read("a",1)])).unwrap());}
  assert!(g.observe(&json!([read("b",1)])).is_err());
 }
 #[test] fn new_ranges_and_actual_changes_are_progress(){
  let mut g=ReadStallGuard::default();for line in 1..=20{assert!(!g.observe(&json!([read("large",line)])).unwrap());}
  for _ in 0..5{g.observe(&json!([read("large",20)])).unwrap();}
  assert!(!g.observe(&json!([["write_file",{}, {"applied":true}]])).unwrap());
  assert!(!g.observe(&json!([read("large",20)])).unwrap());
 }
 #[test] fn batch_reads_and_plan_updates_do_not_mask_stalls(){
  let item=json!(["read_files",{}, {"results":[{"status":"succeeded","result":read("a",1)[2]}]}]);
  let mut g=ReadStallGuard::default();g.observe(&json!([item])).unwrap();
  for _ in 0..5{g.observe(&json!([item])).unwrap();g.observe(&json!([["update_plan",{},{}]])).unwrap();}
  assert!(g.observe(&json!([item])).unwrap());
 }
 #[test] fn overlapping_windows_do_not_count_as_new_lines(){
  let read=|start:u64,end:u64,version:&str|json!(["read_file",{}, {"path":"source","sha256":version,"startLine":start,"startColumn":1,"text":(start..=end).map(|n|format!("line {n}")).collect::<Vec<_>>().join("\n"),"keeperResult":{"status":"succeeded"}}]);
  let mut g=ReadStallGuard::default();assert!(!g.observe(&json!([read(1,100,"v1")])).unwrap());
  for i in 1..6{assert!(!g.observe(&json!([read(i,i+10,"v1")])).unwrap());}
  assert!(g.observe(&json!([read(40,80,"v1")])).unwrap());
  assert!(!g.observe(&json!([read(101,110,"v1")])).unwrap());
  assert!(!g.observe(&json!([read(1,10,"v2")])).unwrap());
 }
 #[test] fn test_progress_does_not_forget_unchanged_source(){
  let mut g=ReadStallGuard::default();g.observe(&json!([read("a",1)])).unwrap();
  g.observe(&json!([["run_tests",{}, {"exitCode":0,"testSummary":{"verdict":"passed","total":2}}]])).unwrap();
  for _ in 0..5{assert!(!g.observe(&json!([read("a",1)])).unwrap());}
  assert!(g.observe(&json!([read("a",1)])).unwrap());
 }
}
