//! Explicit project workspaces. External directories are references, never project-owned files.
use crate::store::Store;
use rusqlite::params;
use serde_json::{Value, json};
use std::path::{Path, PathBuf};

pub(crate) fn initialize(s: &Store) -> Result<(), String> {
    s.conn.execute_batch("CREATE TABLE IF NOT EXISTS agent_project_roots(id TEXT PRIMARY KEY,project_id TEXT NOT NULL,name TEXT NOT NULL,directory TEXT NOT NULL,UNIQUE(project_id,directory));").map_err(|e|e.to_string())
}
fn main_directory(s: &Store, project: &str) -> Result<String, String> {
    s.conn
        .query_row(
            "SELECT directory FROM agent_projects WHERE id=?1",
            [project],
            |r| r.get(0),
        )
        .map_err(|_| "项目不存在".into())
}
pub(crate) fn list(s: &Store, project: &str) -> Result<Value, String> {
    let main = main_directory(s, project)?;
    initialize(s)?;
    let mut result = vec![json!({"id":"main","name":"主目录","directory":main,"primary":true})];
    let mut q = s
        .conn
        .prepare(
            "SELECT id,name,directory FROM agent_project_roots WHERE project_id=?1 ORDER BY rowid",
        )
        .map_err(|e| e.to_string())?;
    let rows=q.query_map([project],|r|Ok(json!({"id":r.get::<_,String>(0)?,"name":r.get::<_,String>(1)?,"directory":r.get::<_,String>(2)?,"primary":false}))).map_err(|e|e.to_string())?;
    for row in rows {
        result.push(row.map_err(|e| e.to_string())?);
    }
    Ok(json!(result))
}
fn checked_path(value: &str) -> Result<PathBuf, String> {
    let path = Path::new(value);
    if !path.is_absolute() || path.parent().is_none() {
        return Err("请选择已有目录的绝对路径，不能关联文件系统根目录".into());
    }
    let mut current = PathBuf::new();
    for part in path.components() {
        if matches!(part, std::path::Component::ParentDir) {
            return Err("目录不能包含 ..".into());
        }
        current.push(part);
        if matches!(part, std::path::Component::Prefix(_)) {
            continue;
        }
        if std::fs::symlink_metadata(&current)
            .map_err(|_| "目录不存在或不可访问")?
            .file_type()
            .is_symlink()
        {
            return Err("关联路径不能包含符号链接".into());
        }
    }
    if !path.is_dir() {
        return Err("只能关联目录".into());
    }
    std::fs::canonicalize(path).map_err(|e| e.to_string())
}
pub(crate) fn resolve(s: &Store, project: &str, args: &Value) -> Result<String, String> {
    let id = match args.get("rootId") {
        None => "main",
        Some(v) => v
            .as_str()
            .filter(|v| !v.is_empty())
            .ok_or("rootId 必须为目录标识")?,
    };
    if id == "main" {
        return main_directory(s, project);
    }
    initialize(s)?;
    let path: String = s
        .conn
        .query_row(
            "SELECT directory FROM agent_project_roots WHERE project_id=?1 AND id=?2",
            params![project, id],
            |r| r.get(0),
        )
        .map_err(|_| "关联目录不存在，请刷新项目目录列表")?;
    let checked = checked_path(&path)?;
    if checked != Path::new(&path) {
        return Err("关联目录位置已变化，请重新关联".into());
    }
    Ok(path)
}
pub(crate) fn change(s: &Store, project: &str, args: &Value) -> Result<Value, String> {
    main_directory(s, project)?;
    initialize(s)?;
    let active:bool=s.conn.query_row("SELECT EXISTS(SELECT 1 FROM agent_model_pending m JOIN agent_sessions s ON s.id=m.session_id WHERE s.project_id=?1)",[project],|r|r.get(0)).map_err(|e|e.to_string())?;
    if active {
        return Err("项目有正在执行的任务，请完成或停止后修改目录关联".into());
    }
    match args["action"].as_str() {
        Some("add") => {
            let name = args["name"].as_str().unwrap_or("").trim();
            if name.is_empty() || name.chars().count() > 40 || name.chars().any(char::is_control) {
                return Err("目录名称须为1–40个字符".into());
            }
            let path = checked_path(args["directory"].as_str().ok_or("缺少目录路径")?)?;
            let existing = list(s, project)?;
            if existing.as_array().unwrap().len() >= 17 {
                return Err("最多关联16个附加目录".into());
            }
            for root in existing.as_array().unwrap() {
                let other = Path::new(root["directory"].as_str().unwrap());
                if path.starts_with(other) || other.starts_with(&path) {
                    return Err("目录与已有目录重叠，请选择独立目录".into());
                }
                if root["name"] == name {
                    return Err("目录名称已存在".into());
                }
            }
            // External roots must not contain project-owned data, which can move on deletion.
            let home = crate::platform_dirs::home_dir()
                .ok_or("无法确定主目录")?
                .join("cangling/projects");
            if path.starts_with(&home) || home.starts_with(&path) {
                return Err("附加目录不能位于 Keeper 管理的项目目录树中或包含它".into());
            }
            s.conn
                .execute(
                    "INSERT INTO agent_project_roots VALUES(?1,?2,?3,?4)",
                    params![
                        uuid::Uuid::new_v4().to_string(),
                        project,
                        name,
                        path.to_string_lossy()
                    ],
                )
                .map_err(|e| e.to_string())?;
        }
        Some("remove") => {
            let id = args["rootId"].as_str().ok_or("缺少目录标识")?;
            if id == "main" {
                return Err("主目录不能取消关联".into());
            }
            s.conn
                .execute(
                    "DELETE FROM agent_project_roots WHERE project_id=?1 AND id=?2",
                    params![project, id],
                )
                .map_err(|e| e.to_string())?;
        }
        _ => return Err("未知目录关联操作".into()),
    }
    list(s, project)
}
pub(crate) fn session_project(s: &Store, session: &str) -> Result<String, String> {
    s.conn
        .query_row(
            "SELECT project_id FROM agent_sessions WHERE id=?1",
            [session],
            |r| r.get(0),
        )
        .map_err(|e| e.to_string())
}
pub(crate) fn scoped_tool(name: &str) -> bool {
    matches!(
        name,
        "list_directory"
            | "read_file"
            | "read_files"
            | "search_files"
            | "write_file"
            | "apply_patch"
            | "run_command"
            | "run_tests"
    )
}
pub(crate) fn prompt(s: &Store, session: &str) -> Result<String, String> {
    let roots = list(s, &session_project(s, session)?)?;
    if roots.as_array().unwrap().len() == 1 {
        return Ok(String::new());
    }
    Ok(format!(
        "\n[项目工作目录]\n{roots}\n文件和命令工具可用 rootId 选择上述目录，省略即主目录。path/cwd 始终相对此目录，不得把名称拼成路径或使用 .. 跨目录。批量读取仅限同一个 rootId；续读/搜索结果也须保留 rootId。操作附加目录前先读取该目录的 AGENTS.md（若有），遵守其局部指导；不要在说明中声称已经执行。指南和技能默认仍取自主目录。不同目录的相同文件名是不同文件。\n"
    ))
}

/// Continuation parameters retain the directory; paths themselves remain relative.
pub(crate) fn tag_continuations(value: &mut Value, id: &str) {
    match value {
        Value::Object(map) => {
            for (key, item) in map.iter_mut() {
                if matches!(
                    key.as_str(),
                    "nextRead" | "nextList" | "readArgs" | "contextReadArgs"
                ) && item.is_object()
                {
                    item["rootId"] = json!(id);
                }
                tag_continuations(item, id);
            }
        }
        Value::Array(items) => {
            for item in items {
                tag_continuations(item, id);
            }
        }
        _ => {}
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn setup() -> (Store, PathBuf) {
        let dir = std::env::temp_dir().join(format!("keeper-roots-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(dir.join("main")).unwrap();
        std::fs::create_dir_all(dir.join("extra")).unwrap();
        let s = Store {
            conn: rusqlite::Connection::open_in_memory().unwrap(),
        };
        s.conn.execute_batch("CREATE TABLE agent_projects(id TEXT PRIMARY KEY,directory TEXT);CREATE TABLE agent_sessions(id TEXT,project_id TEXT);CREATE TABLE agent_model_pending(session_id TEXT);INSERT INTO agent_sessions VALUES('session','p');").unwrap();
        s.conn
            .execute(
                "INSERT INTO agent_projects VALUES('p',?1)",
                [dir.join("main").to_str().unwrap()],
            )
            .unwrap();
        (s, dir)
    }
    #[test]
    fn roots_persist_scope_and_revoke_without_touching_files() {
        let (s, d) = setup();
        std::fs::write(d.join("extra/same.txt"), "external").unwrap();
        let roots = change(
            &s,
            "p",
            &json!({"action":"add","name":"extra","directory":d.join("extra")}),
        )
        .unwrap();
        let id = roots[1]["id"].as_str().unwrap();
        assert_eq!(
            resolve(&s, "p", &json!({})).unwrap(),
            d.join("main").to_str().unwrap()
        );
        assert_eq!(
            resolve(&s, "p", &json!({"rootId":id})).unwrap(),
            d.join("extra").to_str().unwrap()
        );
        assert!(resolve(&s, "another", &json!({"rootId":id})).is_err());
        assert!(resolve(&s, "p", &json!({"rootId":false})).is_err());
        assert!(prompt(&s, "session").unwrap().contains(id));
        initialize(&s).unwrap();
        assert_eq!(list(&s, "p").unwrap().as_array().unwrap().len(), 2);
        s.conn
            .execute("INSERT INTO agent_model_pending VALUES('session')", [])
            .unwrap();
        assert!(change(&s, "p", &json!({"action":"remove","rootId":id})).is_err());
        s.conn
            .execute("DELETE FROM agent_model_pending", [])
            .unwrap();
        change(&s, "p", &json!({"action":"remove","rootId":id})).unwrap();
        assert!(resolve(&s, "p", &json!({"rootId":id})).is_err());
        assert_eq!(
            std::fs::read_to_string(d.join("extra/same.txt")).unwrap(),
            "external"
        );
        std::fs::remove_dir_all(d).unwrap();
    }
    #[test]
    fn reject_overlap_and_unsafe_roots() {
        let (s, d) = setup();
        for path in [
            d.clone(),
            d.join("main"),
            PathBuf::from("relative"),
            PathBuf::from("/"),
            d.join("missing"),
        ] {
            assert!(
                change(
                    &s,
                    "p",
                    &json!({"action":"add","name":"bad","directory":path})
                )
                .is_err()
            );
        }
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(d.join("extra"), d.join("link")).unwrap();
            assert!(
                change(
                    &s,
                    "p",
                    &json!({"action":"add","name":"link","directory":d.join("link")})
                )
                .is_err()
            );
            let roots = change(
                &s,
                "p",
                &json!({"action":"add","name":"extra","directory":d.join("extra")}),
            )
            .unwrap();
            std::fs::rename(d.join("extra"), d.join("old")).unwrap();
            std::os::unix::fs::symlink(d.join("old"), d.join("extra")).unwrap();
            assert!(resolve(&s, "p", &json!({"rootId":roots[1]["id"]})).is_err());
        }
        std::fs::remove_dir_all(d).unwrap();
    }
    #[test]
    fn followups_and_schemas_retain_root() {
        let mut v = json!({"matches":[{"readArgs":{"path":"a"}}],"nextRead":{"path":"b"}});
        tag_continuations(&mut v, "extra");
        assert_eq!(v["matches"][0]["readArgs"]["rootId"], "extra");
        for tool in crate::agent_files::definitions() {
            if scoped_tool(tool["function"]["name"].as_str().unwrap()) {
                assert_eq!(
                    tool["function"]["parameters"]["properties"]["rootId"]["type"],
                    "string"
                );
            }
        }
    }
}
