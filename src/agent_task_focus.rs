//! Task-local scope and bounded recovery for untested capability denials.
use serde_json::Value;

pub(crate) const PROMPT: &str = "\n[当前任务与能力边界]\n以本轮用户请求及最近相关澄清为当前目标；‘写一个脚本’等指代应承接最近相关任务，不由项目里恰好存在的旧代码决定。历史任务的文件、计划和验收要求不能自动成为新任务的前置步骤。用户明确的持续偏好、安全要求和仍适用的限制继续有效；仅针对旧任务的限制不要泛化为平台能力缺失。若新请求与仍适用的禁止联网/项目外访问要求冲突，先澄清，不能自行解除限制。每次修改与验证应直接服务当前目标，发现旧项目的无关缺陷只记录，不顺手修复或运行无关测试。\n能力以本轮工具定义、权限说明和真实执行结果为准。专用MCP工具缺失不等于无法完成：可在现有权限内使用run_command、Python标准库、已安装库及可信公开API补足；不凭空要求凭据或安装依赖，不绕过审批。遥感影像获取任务先加载sentinel-imagery技能，使用已验证公开数据源，不凭过时记忆编造接口或公共账号。目录查询无记录只能说明该目录没有命中，不证明公开数据源没有数据或不能下载。先核对区域、日期、过滤条件；缺少年份等关键参数时询问。未实际检查网络或下载路径时应说‘尚未核实’，不能声称没有网络/下载能力。\n联网检索时，搜索摘要与网页正文是不同证据。用户要求读取网页正文时，应调用已提供的网页读取工具核对；read_tool_result 只读取已有工具结果快照，不是网页抓取。未实际抓取成功不可声称已读正文；工具缺失、限流或访问失败应明确说明，不得将对应计划步骤标为已完成。\n目录记录未返回media/imageUrl，不代表后端没有影像或预览：按可信服务契约检查媒体接口或已授权本地文件；不要猜测凭据、服务地址或下载URL。整景footprint只代表覆盖范围，不是分类掩膜、目标分布或水稻面积。请求显示实际影像/分类结果时不要以覆盖框替代；若只能显示覆盖范围，明确说明。\n";

pub(crate) const REVIEW: &str = "运行时能力核查：当前工具包含 run_command，但本轮尚无命令执行证据支持刚才的能力否定。专用MCP没有下载/预览工具、目录没有命中，不证明环境不能联网、下载或提供影像。请只围绕当前目标核对可用接口/已授权脚本，或询问缺少的必要参数；不要修复无关旧代码、重跑无关测试。用户限制、已拒绝操作、审批和任务预算仍然有效，不得绕过。若确实不能核实，明确区分‘尚未核实’和‘已尝试失败’。只提供这一次核查提醒，无需为回应提醒重复相同查询。";

pub(crate) fn needs_capability_review(text: &str, evidence: &Value, tools: &[Value]) -> bool {
    if !tools.iter().any(|t| t["function"]["name"] == "run_command") { return false; }
    let calls = evidence["calls"].as_array();
    // Never resurrect a refused/interrupted operation or mistake an already attempted
    // command for absence of capability evidence. This review is advisory, not a ban.
    if calls.is_some_and(|c| c.iter().any(|v| v["tool"] == "run_command" || matches!(v["status"].as_str(), Some("rejected"|"stopped"|"pending_approval")))) { return false; }
    if evidence["truncated"] == true { return false; }
    let text = text.to_lowercase();
    ["没有外网下载能力", "没有外网访问能力", "没有网络访问能力", "不具备从项目外或网络获取数据的能力", "没有我可用的下载通道", "没有可用的下载通道", "无法在本环境完成\"下载\"", "没有\"预览图像\"", "没有“预览图像”", "cannot access the internet", "no internet access", "no download capability"].iter().any(|v| text.contains(v))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    fn tools() -> Vec<Value> { vec![json!({"function":{"name":"run_command"}})] }
    #[test]
    fn catalog_miss_is_not_network_failure() {
        let evidence=json!({"calls":[{"tool":"mcp_catalog_search","status":"succeeded"}]});
        assert!(needs_capability_review("没有我可用的下载通道",&evidence,&tools()));
        assert!(needs_capability_review("目录里没有\"预览图像\"",&evidence,&tools()));
        assert!(!needs_capability_review("未找到影像，请确认年份",&evidence,&tools()));
        assert!(!needs_capability_review("已下载影像，尚未验证分类精度",&evidence,&tools()));
    }
    #[test]
    fn respects_real_attempts_refusals_and_unknown_evidence() {
        for call in [json!({"tool":"run_command","status":"failed"}),json!({"tool":"mcp","status":"rejected"}),json!({"tool":"mcp","status":"stopped"}),json!({"tool":"mcp","status":"pending_approval"})] {
            assert!(!needs_capability_review("no internet access",&json!({"calls":[call]}),&tools()));
        }
        assert!(!needs_capability_review("no internet access",&json!({"calls":[],"truncated":true}),&tools()));
        assert!(!needs_capability_review("no internet access",&json!({"calls":[]}),&[]));
    }
}
