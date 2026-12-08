//! Short-lived, same-task reuse of successful canonical tests; never caches failures.
use cap_std::fs::Dir;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{io::Read, time::Instant};

pub(crate) const PROMPT: &str = "\n[测试复用规则]\n测试通过后，只有相关代码、配置、依赖变化、外部环境变化或未解决问题才重测。仅更新 README 或计划不应重跑。run_tests 可能返回 reused=true：这是已有测试证据，不是本次新执行。确需重复测试时提供具体 rerunReason（如外部服务已重启、排查偶发失败）；不得编造理由规避复用。";

// Fail open to real execution when the bounded scan cannot establish a fingerprint.
pub(crate) fn fingerprint(root: &Dir) -> Option<String> {
    fn walk(
        dir: &Dir,
        prefix: &str,
        h: &mut Sha256,
        count: &mut usize,
        bytes: &mut u64,
        start: Instant,
    ) -> Option<()> {
        if prefix.bytes().filter(|b| *b == b'/').count() > 64 {
            return None;
        }
        let mut entries = dir
            .entries()
            .ok()?
            .take(10001)
            .collect::<Result<Vec<_>, _>>()
            .ok()?;
        if entries.len() > 10000 {
            return None;
        }
        entries.sort_by_key(|e| e.file_name());
        for entry in entries {
            if start.elapsed().as_secs() >= 2 || *count >= 10000 {
                return None;
            }
            *count += 1;
            let name = entry.file_name();
            let name = name.to_str()?;
            if matches!(name, ".git" | "__pycache__")
                || (prefix == "/tmp" && name == "keeper-results")
                || (name.starts_with("keeper-test-") && name.ends_with(".log"))
            {
                continue;
            }
            let path = format!("{prefix}/{name}");
            let meta = dir.symlink_metadata(name).ok()?;
            if meta.file_type().is_symlink() {
                return None;
            }
            if meta.is_dir() {
                h.update(b"dir\0");
                h.update(path.as_bytes());
                walk(&dir.open_dir(name).ok()?, &path, h, count, bytes, start)?;
            } else if meta.is_file() {
                // Documentation-only edits do not invalidate code tests. A caller can always force a rerun.
                if name == "README.md" {
                    continue;
                }
                *bytes = bytes.checked_add(meta.len())?;
                if *bytes > 64 * 1024 * 1024 {
                    return None;
                }
                h.update(b"file\0");
                h.update(path.as_bytes());
                h.update(meta.len().to_le_bytes());
                let mut f = dir.open(name).ok()?.take(meta.len() + 1);
                let mut buf = [0u8; 16384];
                let mut read = 0u64;
                loop {
                    let n = f.read(&mut buf).ok()?;
                    if n == 0 {
                        break;
                    }
                    read += n as u64;
                    h.update(&buf[..n]);
                    if start.elapsed().as_secs() >= 2 {
                        return None;
                    }
                }
                if read != meta.len() {
                    return None;
                }
            } else {
                return None;
            }
        }
        Some(())
    }
    let mut h = Sha256::new();
    walk(root, "", &mut h, &mut 0, &mut 0, Instant::now())?;
    for key in [
        "PATH",
        "HOME",
        "USERPROFILE",
        "SystemRoot",
        "SYSTEMROOT",
        "TEMP",
        "TMP",
        "TMPDIR",
        "LANG",
        "LC_ALL",
        "PATHEXT",
        "APPDATA",
    ] {
        h.update(key.as_bytes());
        h.update(format!("{:?}", std::env::var_os(key)).as_bytes());
    }
    Some(format!("{:x}", h.finalize()))
}
pub(crate) fn reuse(
    conn: &rusqlite::Connection,
    session: &str,
    response: &str,
    run: &str,
    review: &Value,
    args: &Value,
) -> Option<Value> {
    if args.get("rerunReason").is_some() {
        return None;
    }
    let fingerprint = review["testFingerprint"].as_str()?;
    let (previous,output,updated):(String,String,i64)=conn.query_row("SELECT id,output,updated_at FROM agent_runs WHERE session_id=?1 AND response_id=?2 AND tool='run_tests' AND id<>?3 AND status='succeeded' ORDER BY rowid DESC LIMIT 1",rusqlite::params![session,response,run],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?))).ok()?;
    if !(0..=300_000).contains(&(chrono::Utc::now().timestamp_millis() - updated)) {
        return None;
    }
    let mut value: Value = serde_json::from_str(&output).ok()?;
    let evidence_time = value["evidenceAt"].as_i64().unwrap_or(updated);
    if !(0..=300_000).contains(&(chrono::Utc::now().timestamp_millis() - evidence_time)) {
        return None;
    }
    if value["testSummary"]["verdict"] != "passed"
        || value["testSummary"]["total"].as_u64()? == 0
        || value["testSummary"]["incompleteOutput"] == true
        || value["exitCode"] != 0
        || value["timedOut"] == true
        || value["stopped"] == true
        || value["testFingerprint"].as_str() != Some(fingerprint)
        || value["testId"] != review["testId"]
    {
        return None;
    }
    let unsafe_work:bool=conn.query_row("SELECT EXISTS(SELECT 1 FROM agent_runs WHERE session_id=?1 AND response_id=?2 AND rowid>(SELECT rowid FROM agent_runs WHERE id=?3) AND id<>?4 AND tool NOT IN ('read_file','read_files','read_tool_result','load_tool_group','search_capabilities','list_directory','search_files','update_plan','write_file','apply_patch'))",rusqlite::params![session,response,previous,run],|r|r.get(0)).ok()?;
    if unsafe_work {
        return None;
    }
    value["reused"] = json!(true);
    value["executed"] = json!(false);
    if value["reusedFromRunId"].is_null() {
        value["reusedFromRunId"] = json!(previous);
    }
    value["evidenceAt"] = json!(evidence_time);
    value["guidance"] = json!(
        "未重复执行或请求审批：复用本任务五分钟内相同测试的通过记录；项目内容未变（忽略 README.md、测试日志和 Python 缓存）。这不是新的测试运行；外部环境变化或需验证偶发问题时提供具体 rerunReason 重新审批执行。"
    );
    Some(value)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn generated_result_files_do_not_invalidate_source_fingerprint() {
        let path=std::env::temp_dir().join(format!("keeper-fingerprint-results-{}",uuid::Uuid::new_v4()));
        std::fs::create_dir_all(path.join("tmp")).unwrap();std::fs::write(path.join("source.py"),"pass").unwrap();
        let root=Dir::open_ambient_dir(&path,cap_std::ambient_authority()).unwrap();let initial=fingerprint(&root).unwrap();
        std::fs::create_dir(path.join("tmp/keeper-results")).unwrap();std::fs::write(path.join("tmp/keeper-results/result.json"),"evidence").unwrap();
        assert_eq!(fingerprint(&root).unwrap(),initial);std::fs::write(path.join("source.py"),"changed").unwrap();assert_ne!(fingerprint(&root).unwrap(),initial);
        std::fs::remove_dir_all(path).unwrap();
    }
    #[test]
    fn fingerprint_tracks_code_config_and_unreadable_scopes() {
        let path = std::env::temp_dir().join(format!("keeper-reuse-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir(&path).unwrap();
        let root = Dir::open_ambient_dir(&path, cap_std::ambient_authority()).unwrap();
        std::fs::write(path.join("service.py"), "code").unwrap();
        let initial = fingerprint(&root).unwrap();
        std::fs::write(path.join("README.md"), "docs").unwrap();
        std::fs::write(path.join("keeper-test-x.log"), "logs").unwrap();
        assert_eq!(fingerprint(&root).unwrap(), initial);
        std::fs::write(path.join("service.py"), "edit").unwrap();
        assert_ne!(fingerprint(&root).unwrap(), initial);
        let changed = fingerprint(&root).unwrap();
        std::fs::write(path.join(".env"), "config").unwrap();
        assert_ne!(fingerprint(&root).unwrap(), changed);
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink("service.py", path.join("link")).unwrap();
            assert!(fingerprint(&root).is_none());
        }
        drop(root);
        std::fs::remove_dir_all(path).unwrap();
    }
    #[test]
    fn reuse_requires_passed_matching_recent_evidence_and_honors_reason() {
        let c = rusqlite::Connection::open_in_memory().unwrap();
        c.execute_batch("CREATE TABLE agent_runs(id TEXT,session_id TEXT,response_id TEXT,tool TEXT,status TEXT,output TEXT,updated_at INTEGER);").unwrap();
        let output = json!({"testFingerprint":"fp","testId":"unit","exitCode":0,"testSummary":{"verdict":"passed","total":29}});
        let now = chrono::Utc::now().timestamp_millis();
        c.execute(
            "INSERT INTO agent_runs VALUES('old','s','r','run_tests','succeeded',?1,?2)",
            rusqlite::params![output.to_string(), now],
        )
        .unwrap();
        let review = json!({"testFingerprint":"fp","testId":"unit"});
        let args = json!({});
        let cached = reuse(&c, "s", "r", "new", &review, &args).unwrap();
        assert_eq!(cached["reused"], true);
        assert_eq!(cached["executed"], false);
        assert!(reuse(&c, "s", "other", "new", &review, &args).is_none());
        assert!(
            reuse(
                &c,
                "s",
                "r",
                "new",
                &json!({"testFingerprint":"changed","testId":"unit"}),
                &args
            )
            .is_none()
        );
        assert!(
            reuse(
                &c,
                "s",
                "r",
                "new",
                &review,
                &json!({"rerunReason":"外部服务已经重启，需要重新验证"})
            )
            .is_none()
        );
        c.execute(
            "INSERT INTO agent_runs VALUES('cached','s','r','run_tests','succeeded',?1,?2)",
            rusqlite::params![cached.to_string(), now],
        )
        .unwrap();
        assert!(reuse(&c, "s", "r", "third", &review, &args).is_some());
        c.execute(
            "INSERT INTO agent_runs VALUES('shell','s','r','run_command','succeeded','{}',?1)",
            [now],
        )
        .unwrap();
        assert!(reuse(&c, "s", "r", "new", &review, &args).is_none());
        c.execute("DELETE FROM agent_runs WHERE id IN ('shell','cached')", [])
            .unwrap();
        c.execute("UPDATE agent_runs SET updated_at=?1", [now - 301000])
            .unwrap();
        assert!(reuse(&c, "s", "r", "new", &review, &args).is_none());
        c.execute("UPDATE agent_runs SET output=?1,updated_at=?2",rusqlite::params![json!({"testFingerprint":"fp","testId":"unit","exitCode":1,"testSummary":{"verdict":"failed","total":29}}).to_string(),now]).unwrap();
        assert!(reuse(&c, "s", "r", "new", &review, &args).is_none());
    }
}
