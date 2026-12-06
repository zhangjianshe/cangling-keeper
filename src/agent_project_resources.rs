//! Project-local managed assets. Database records carry identity, never image payloads.
use cap_std::fs::Dir;
use std::io::{Read, Write};

pub(crate) fn directory(root: &Dir, parts: &[&str]) -> Result<Dir, String> {
    let mut current = root.try_clone().map_err(|e| e.to_string())?;
    for name in parts {
        if name.is_empty() || name.contains(['/', '\\']) || matches!(*name, "." | "..") {
            return Err("无效资源目录".into());
        }
        match current.create_dir(name) {
            Ok(()) => {}
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {}
            Err(e) => return Err(format!("创建资源目录失败：{e}")),
        }
        let meta = current.symlink_metadata(name).map_err(|e| e.to_string())?;
        if !meta.is_dir() || meta.file_type().is_symlink() {
            return Err("资源目录不能是链接或普通文件".into());
        }
        current = current.open_dir(name).map_err(|e| e.to_string())?;
    }
    Ok(current)
}
pub(crate) fn initialize(root: &Dir) -> Result<(), String> {
    for category in ["earth", "previews", "analysis"] {
        directory(root, &["resources", "images", category])?;
    }
    Ok(())
}
fn asset_path(owner: &str, sha: &str, mime: &str) -> Result<String, String> {
    if sha.len() != 64 || !sha.bytes().all(|c| c.is_ascii_hexdigit()) {
        return Err("无效资源哈希".into());
    }
    let ext = match mime {
        "image/png" => "png", "image/jpeg" => "jpg", "image/webp" => "webp",
        _ => return Err("不支持的资源类型".into()),
    };
    Ok(format!("resources/images/earth/{}/{sha}.{ext}", crate::agent_actions::hash(owner.as_bytes())))
}
pub(crate) fn read(root: &Dir, path: &str, sha: &str) -> Result<Vec<u8>, String> {
    let bytes = crate::agent_files::image_bytes(root, path)?;
    if crate::agent_actions::hash(&bytes) != sha { return Err("图片资源已被修改，哈希校验失败".into()); }
    Ok(bytes)
}
pub(crate) fn write(root: &Dir, owner: &str, sha: &str, mime: &str, bytes: &[u8]) -> Result<String, String> {
    if crate::agent_actions::hash(bytes) != sha { return Err("图片资源内容与哈希不符".into()); }
    let path = asset_path(owner, sha, mime)?;
    initialize(root)?;
    let parts: Vec<_> = path.split('/').collect();
    let parent = directory(root, &parts[..parts.len()-1])?;
    let name = parts[parts.len()-1];
    let mut options = cap_std::fs::OpenOptions::new(); options.write(true).create_new(true);
    match parent.open_with(name, &options) {
        Ok(mut file) => {
            if let Err(e) = file.write_all(bytes).and_then(|_|file.sync_all()) {
                let _ = parent.remove_file(name); return Err(format!("保存图片资源失败：{e}"));
            }
        }
        Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {
            let meta=parent.symlink_metadata(name).map_err(|e|e.to_string())?;
            if !meta.is_file() || meta.file_type().is_symlink() { return Err("资源文件不能是链接".into()); }
            let mut stored=Vec::new();parent.open(name).map_err(|e|e.to_string())?.take(4*1024*1024+1).read_to_end(&mut stored).map_err(|e|e.to_string())?;
            if stored!=bytes {return Err("已有资源文件内容不匹配，未覆盖".into());}
        }
        Err(e) => return Err(format!("保存图片资源失败：{e}")),
    }
    Ok(path)
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn assets_are_immutable_and_project_local() {
        let path=std::env::temp_dir().join(format!("keeper-resources-{}",uuid::Uuid::new_v4()));
        std::fs::create_dir(&path).unwrap();let root=Dir::open_ambient_dir(&path,cap_std::ambient_authority()).unwrap();
        initialize(&root).unwrap();let bytes=b"fixture";let sha=crate::agent_actions::hash(bytes);
        let file=write(&root,"owner",&sha,"image/png",bytes).unwrap();
        assert_eq!(read(&root,&file,&sha).unwrap(),bytes);assert_eq!(write(&root,"owner",&sha,"image/png",bytes).unwrap(),file);
        std::fs::write(path.join(&file),"changed").unwrap();assert!(read(&root,&file,&sha).is_err());assert!(write(&root,"owner",&sha,"image/png",bytes).is_err());
        assert!(write(&root,"owner","../../bad","image/png",bytes).is_err());
        drop(root);std::fs::remove_dir_all(path).unwrap();
    }
    #[cfg(unix)]
    #[test]
    fn resource_directory_links_are_rejected() {
        let path=std::env::temp_dir().join(format!("keeper-resource-link-{}",uuid::Uuid::new_v4()));std::fs::create_dir(&path).unwrap();
        std::os::unix::fs::symlink(std::env::temp_dir(),path.join("resources")).unwrap();
        let root=Dir::open_ambient_dir(&path,cap_std::ambient_authority()).unwrap();assert!(initialize(&root).is_err());drop(root);std::fs::remove_dir_all(path).unwrap();
    }
}
