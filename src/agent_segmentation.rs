//! Account-scoped pixel segmentation. Remote endpoint is host configuration, never client input.
use crate::{AppState,store::Store};
use serde_json::{Value,json};
use base64::Engine;
use cap_std::fs::Dir;
use std::{sync::Arc,time::Duration};
fn context(s:&Store,args:&Value)->Result<(String,String,String),String>{
 let owner=crate::agent_account::owner(s)?;
 if args["accountKey"].as_str()!=Some(&owner){return Err("账户已切换，请重新打开地球".into());}
 let project=args["projectId"].as_str().ok_or("缺少项目")?;
 crate::agent_earth::key(s,project)?;
 let path:String=s.conn.query_row("SELECT directory FROM agent_projects WHERE id=?1 AND NOT EXISTS(SELECT 1 FROM agent_project_trash WHERE project_id=?1)",[project],|r|r.get(0)).map_err(|_|"项目不存在或已删除")?;
 Ok((owner,project.into(),path))
}
fn table(s:&Store)->Result<(),String>{s.conn.execute_batch("CREATE TABLE IF NOT EXISTS earth_segment_results(id TEXT PRIMARY KEY,owner TEXT NOT NULL,project TEXT NOT NULL,directory TEXT NOT NULL,bytes INTEGER NOT NULL);").map_err(|e|e.to_string())}
fn png(raw:&str)->Result<Vec<u8>,String>{
 if raw.len()>8_500_000{return Err("图片过大".into());}
 let bytes=base64::engine::general_purpose::STANDARD.decode(raw.strip_prefix("data:image/png;base64,").unwrap_or(raw)).map_err(|_|"无效PNG编码")?;
 if bytes.len()<24 || bytes.len()>6_000_000 || &bytes[..8]!=b"\x89PNG\r\n\x1a\n" {return Err("需要不超过6MB的PNG截图".into());}
 let w=u32::from_be_bytes(bytes[16..20].try_into().unwrap());let h=u32::from_be_bytes(bytes[20..24].try_into().unwrap());
 if w==0||h==0||w>4096||h>4096||u64::from(w)*u64::from(h)>6_000_000{return Err("截图限4096边长、600万像素".into());}Ok(bytes)
}
fn result_dir(project:&str,id:&str,create:bool)->Result<Dir,String>{
 let mut dir=Dir::open_ambient_dir(project,cap_std::ambient_authority()).map_err(|_|"项目目录不可用")?;
 for part in ["tmp","keeper-segmentation",id]{
  if create {match dir.create_dir(part){Ok(())=>{},Err(e)if e.kind()==std::io::ErrorKind::AlreadyExists=>{},Err(_)=>return Err("无法创建分割目录".into())}}
  let meta=dir.symlink_metadata(part).map_err(|_|"结果文件缺失")?;
  if !meta.is_dir()||meta.file_type().is_symlink(){return Err("分割目录不能是链接".into());}dir=dir.open_dir(part).map_err(|_|"结果目录不可用")?;
 }Ok(dir)
}
pub(crate) async fn segment(core:&Arc<AppState>,args:&Value)->Result<Value,String>{
 if args["viewSnapshot"].to_string().len()>12000{return Err("截图视图元数据过大".into());}
 let before={let s=core.store.lock().map_err(|e|e.to_string())?;context(&s,args)?};
 let config:Value=serde_json::from_slice(&std::fs::read(core.data_dir.join("segmentation.json")).map_err(|_|"地球分割服务尚未配置")?).map_err(|_|"分割配置无效")?;
 let url=config["url"].as_str().ok_or("分割地址缺失")?;let token=config["token"].as_str().filter(|s|!s.is_empty()).ok_or("分割凭证缺失")?;
 let image=args["image"].as_str().ok_or("缺少截图")?;let source=png(image)?;
 let mut request=json!({"image":image});for key in ["mode","text","points","box","threshold","maxMasks"]{if let Some(v)=args.get(key){request[key]=v.clone();}}
 let client=reqwest::Client::builder().no_proxy().connect_timeout(Duration::from_secs(8)).timeout(Duration::from_secs(120)).redirect(reqwest::redirect::Policy::none()).build().map_err(|e|e.to_string())?;
 let response=client.post(format!("{}/segment",url.trim_end_matches('/'))).bearer_auth(token).json(&request).send().await.map_err(|_|"无法连接分割服务，请检查服务状态")?;
 let status=response.status();
 // Bound streamed responses even if Content-Length is missing or untrusted.
 use futures_util::StreamExt;let mut stream=response.bytes_stream();let mut bytes=Vec::new();while let Some(chunk)=stream.next().await{let chunk=chunk.map_err(|_|"分割结果传输失败")?;if bytes.len()+chunk.len()>18_000_000{return Err("分割响应超过上限".into());}bytes.extend_from_slice(&chunk);}
 if !status.is_success(){let detail:Value=serde_json::from_slice(&bytes).unwrap_or(Value::Null);return Err(format!("分割服务 {}：{}",status,detail["detail"].as_str().unwrap_or("请求失败").chars().take(240).collect::<String>()));}
 let mut result:Value=serde_json::from_slice(&bytes).map_err(|_|"分割结果格式无效")?;
 let mask=png(result["maskPng"].as_str().ok_or("缺少掩膜")?)?;let overlay=png(result["overlayPng"].as_str().ok_or("缺少预览")?)?;
 if source[16..24]!=mask[16..24]||source[16..24]!=overlay[16..24]{return Err("分割结果尺寸与截图不一致".into());}
 let id=uuid::Uuid::new_v4().to_string();let path=format!("tmp/keeper-segmentation/{id}");result.as_object_mut().ok_or("结果不是对象")?.remove("maskPng");result.as_object_mut().unwrap().remove("overlayPng");
 result["id"]=json!(id);result["sourcePath"]=json!(format!("{path}/source.png"));result["maskPath"]=json!(format!("{path}/mask.png"));result["overlayPath"]=json!(format!("{path}/overlay.png"));result["metadataPath"]=json!(format!("{path}/result.json"));result["viewSnapshot"]=args["viewSnapshot"].clone();result["georeferenced"]=json!(false);result["coordinateSystem"]=json!("image_pixels");
 for name in ["mask","overlay","source","result"]{result[format!("{name}Url")]=json!(format!("/api/earth/segmentation/{id}/{name}"));}
 let metadata=serde_json::to_vec_pretty(&result).map_err(|e|e.to_string())?;let size=source.len()+mask.len()+overlay.len()+metadata.len();
 let s=core.store.lock().map_err(|e|e.to_string())?;if context(&s,args)?!=before{return Err("账户或项目目录已切换，未保存旧结果".into());}table(&s)?;
 let used:i64=s.conn.query_row("SELECT COALESCE(SUM(bytes),0) FROM earth_segment_results WHERE owner=?1",[&before.0],|r|r.get(0)).map_err(|e|e.to_string())?;if used+size as i64>256*1024*1024{return Err("分割结果登记容量已达256MiB，请联系管理员清理登记记录".into());}
 let dir=result_dir(&before.2,&id,true)?;use std::io::Write;
 for (name,data)in [("source.png",source),("mask.png",mask),("overlay.png",overlay),("result.json",metadata)]{let mut opts=cap_std::fs::OpenOptions::new();opts.write(true).create_new(true);dir.open_with(name,&opts).and_then(|mut f|f.write_all(&data)).map_err(|_|"结果保存失败，未登记为完成")?;}
 s.conn.execute("INSERT INTO earth_segment_results VALUES(?1,?2,?3,?4,?5)",rusqlite::params![id,before.0,before.1,path,size as i64]).map_err(|e|e.to_string())?;Ok(result)
}
pub(crate) fn asset(s:&Store,id:&str,kind:&str)->Result<(String,Vec<u8>),String>{
 uuid::Uuid::parse_str(id).map_err(|_|"无效结果ID")?;let name=match kind{"mask"=>"mask.png","overlay"=>"overlay.png","source"=>"source.png","result"=>"result.json",_=>return Err("无效结果文件".into())};table(s)?;
 let owner=crate::agent_account::owner(s)?;let project:String=s.conn.query_row("SELECT p.directory FROM earth_segment_results r JOIN agent_projects p ON p.id=r.project WHERE r.id=?1 AND r.owner=?2 AND NOT EXISTS(SELECT 1 FROM agent_project_trash t WHERE t.project_id=p.id)",rusqlite::params![id,owner],|r|r.get(0)).map_err(|_|"结果不存在或不属于当前账户")?;
 let dir=result_dir(&project,id,false)?;let meta=dir.symlink_metadata(name).map_err(|_|"结果已缺失")?;if !meta.is_file()||meta.file_type().is_symlink()||meta.len()>6_000_000{return Err("结果文件无效".into());}
 let bytes=dir.read(name).map_err(|_|"无法读取结果")?;Ok((if kind=="result"{"application/json"}else{"image/png"}.into(),bytes))
}
