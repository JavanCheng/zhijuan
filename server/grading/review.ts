// 「待人工复核 / 尚未定分」的统一 SQL 口径。
// 批改进度、发布门槛与自动确认都引用这里，避免各处各算一套。
// 代码题部分分沿用原有规则：测试点可以给部分分，但教师仍可复核；
// 人工题、简答、尚未评分、AI 初评失败或运行时异常也必须人工处理。
// 注意：本表达式只判断「是否属于需人工处理的答案」；统计待复核 / 发布门槛的调用方
// 还必须同时加 a.final_score IS NULL。AI 初评成功后 final_score 已有值，
// 即使 q.type='short' 或 needs_manual=1 命中本表达式，也不会计入待复核。
export const reviewRequired = `(q.needs_manual = 1 OR q.type = 'short' OR a.auto_score IS NULL
  OR (q.type = 'code' AND a.auto_score < q.score)
  OR CASE WHEN json_valid(a.auto_detail_json) THEN
    COALESCE(json_extract(a.auto_detail_json, '$.needsManual'), 0) = 1
    OR json_extract(a.auto_detail_json, '$.runtimeError') IS NOT NULL ELSE 0 END)`;
