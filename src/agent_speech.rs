//! Audio is forwarded only to the host-configured self-hosted ASR service, never persisted.
use base64::{Engine, engine::general_purpose::STANDARD};
use serde_json::{Value,json};
use std::time::Duration;
const MAX_AUDIO:usize=1024*1024;
fn endpoint()->Result<reqwest::Url,String>{
    let raw=std::env::var("KEEPER_ASR_URL").unwrap_or_else(|_|"https://voice.cangling.cn:22002".into());
    let url=reqwest::Url::parse(&raw).map_err(|_|"语音服务地址无效")?;
    if !matches!(url.scheme(),"http"|"https") || url.host_str().is_none() || !url.username().is_empty() || url.password().is_some() || url.query().is_some() || url.fragment().is_some() || !matches!(url.path(),""|"/"){return Err("KEEPER_ASR_URL 须为无凭据、无路径的 HTTP(S) 服务地址".into());}
    Ok(url)
}
fn audio(args:&Value)->Result<(Vec<u8>,&str),String>{
    let mime=args["mimeType"].as_str().ok_or("缺少录音格式")?;
    if !matches!(mime,"audio/webm"|"audio/webm;codecs=opus"|"audio/ogg"|"audio/ogg;codecs=opus"|"audio/mp4"|"audio/wav"){return Err("不支持的录音格式".into());}
    let encoded=args["audio"].as_str().ok_or("缺少录音数据")?;
    if encoded.len()>MAX_AUDIO.div_ceil(3)*4{return Err("录音超过1 MiB，请缩短录音".into());}
    let bytes=STANDARD.decode(encoded).map_err(|_|"录音编码无效")?;
    if bytes.is_empty() || bytes.len()>MAX_AUDIO{return Err("录音为空或超过1 MiB".into());}
    Ok((bytes,mime))
}
fn client()->Result<reqwest::Client,String>{reqwest::Client::builder().no_proxy().redirect(reqwest::redirect::Policy::none()).timeout(Duration::from_secs(120)).build().map_err(|e|e.to_string())}
pub(crate) async fn status()->Result<Value,String>{
    let response=client()?.get(endpoint()?.join("health").map_err(|e|e.to_string())?).timeout(Duration::from_secs(3)).send().await;
    let available=response.is_ok_and(|r|r.status().is_success());
    Ok(json!({"available":available,"maxBytes":MAX_AUDIO,"maxSeconds":90,"message":if available{"自建语音识别服务可用"}else{"自建语音识别服务未就绪，请启动 keeper-speech 服务"}}))
}
pub(crate) async fn transcribe(args:&Value)->Result<Value,String>{
    let (bytes,mime)=audio(args)?;
    let response=client()?.post(endpoint()?.join("transcribe").map_err(|e|e.to_string())?).header("Content-Type",mime).body(bytes).send().await.map_err(|_|"语音服务连接失败或识别超时，请检查自建服务".to_string())?;
    if !response.status().is_success(){return Err(format!("语音识别服务返回 {}，请检查服务日志",response.status()));}
    if response.content_length().is_some_and(|n|n>128*1024){return Err("语音服务结果过大".into());}
    let mut response=response;let mut data=Vec::new();
    while let Some(chunk)=response.chunk().await.map_err(|_|"读取语音识别结果失败")?{if data.len()+chunk.len()>128*1024{return Err("语音服务结果过大".into());}data.extend_from_slice(&chunk);}
    let result:Value=serde_json::from_slice(&data).map_err(|_|"语音服务未返回有效 JSON")?;
    let text=result["text"].as_str().ok_or("语音服务未返回文字")?.trim();
    if text.chars().count()>32000{return Err("识别文字过长".into());}
    Ok(json!({"text":text}))
}
#[cfg(test)]mod tests{
use super::*;
#[test]fn validates_audio_before_sending(){assert!(audio(&json!({"audio":"","mimeType":"audio/webm"})).is_err());assert!(audio(&json!({"audio":"%%%","mimeType":"audio/webm"})).is_err());assert!(audio(&json!({"audio":"YQ==","mimeType":"text/plain"})).is_err());assert!(audio(&json!({"audio":"YQ==","mimeType":"audio/webm"})).is_ok());assert!(audio(&json!({"audio":"a".repeat(MAX_AUDIO*2),"mimeType":"audio/webm"})).is_err());}
}
