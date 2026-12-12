// 主观题 AI 初评：使用教师自己配置的模型，为简答、主观填空、无测试点代码题给出并直接写入最终分（教师可改）；未配置或失败时保留人工评分。
// AI 输出始终视为不可信：先解析 JSON、按题号匹配、分数夹到合法区间；失败时保留人工评分。
import { nowIso, run } from '../db.ts';
import { callTeacherModel, resolveAiConfig, AiConfigError } from '../ai.ts';
import { stripTags } from '../import/html.ts';
import { isAnswered, round2 } from '../../shared/grading.ts';
import type { AnswerSpec, GradeDetail, QuestionType, StudentAnswer } from '../../shared/types.ts';
import type { QuestionRow } from '../serialize.ts';

const MAX_BATCH = 8;
const AI_TIMEOUT_MS = 30_000;
const AI_MAX_TOKENS = 2048;
const STEM_LIMIT = 4_000;
const ANSWER_LIMIT = 4_000;
const CODE_LIMIT = 8_000;

const SYSTEM_PROMPT = `你是「智卷」在线测评系统的阅卷助手。教师会给你一组需要人工判断的题目、参考答案和学生作答，请给出克制、可解释的初评分。
只输出一个 JSON 对象，不要 Markdown 代码围栏、不要解释、不要注释。

输出结构：
{"grades":[{"seq":5,"score":8.5,"comment":"要点基本完整，结论正确。"}]}

评分规则：
1. score 必须是数字，范围是 0 到该题的 maxScore；maxScore 是本次 AI 需要评价的部分，不一定是整题满分。
2. 按参考答案和 gradingScope 给分；学生表述与参考答案不同但语义正确时不要扣分。
3. 未作答、答非所问或完全错误给 0 分；不要因为篇幅短而随意扣分。
4. comment 用 1–2 句中文说明得分或扣分理由，面向教师，不要编造学生没有写的内容。
5. 只返回输入 questions 中出现的 seq，不要新增题号，不要遗漏题目。`;

interface ManualAnswerInput {
  answerId: number;
  question: QuestionRow;
  raw: StudentAnswer | null;
  detail: GradeDetail;
}

interface Target {
  answerId: number;
  questionId: number;
  seq: number;
  type: QuestionType;
  questionScore: number;
  baseScore: number;
  aiMaxScore: number;
  detail: GradeDetail;
  stem: string;
  reference: string;
  studentAnswer: string;
  scopeNote: string;
}

interface RawGrade {
  seq?: unknown;
  questionId?: unknown;
  id?: unknown;
  score?: unknown;
  comment?: unknown;
}

export interface AiGradeOutcome {
  attempted: boolean;
  graded: number;
  error?: string;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function formatScore(value: number): string {
  const rounded = round2(value);
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(2).replace(/0+$/, '').replace(/\.$/, '');
}

function parseAnswerJson(raw: string | null): AnswerSpec | null {
  if (!raw) return null;
  try {
    return JSON.parse(raw) as AnswerSpec;
  } catch {
    return null;
  }
}

function referenceText(question: QuestionRow, answer: AnswerSpec | null): string {
  if (!answer) return '未提供参考答案。';
  switch (answer.kind) {
    case 'reference':
      return answer.text.trim() || '未提供参考答案。';
    case 'fill': {
      const scores = answer.blankScores;
      return answer.blanks
        .map((accepted, index) => {
          const score = scores?.[index] != null ? `，${formatScore(scores[index])} 分` : '';
          const manual = answer.manualBlanks?.[index] ? '，主观空' : '';
          return `第 ${index + 1} 空：${accepted.join(' / ') || '（无）'}${score}${manual}`;
        })
        .join('\n');
    }
    case 'choice':
      return answer.keys.join('、') || '未提供参考答案。';
    case 'bool':
      return answer.value ? '正确' : '错误';
    default:
      return '未提供参考答案。';
  }
}

function studentAnswerText(question: QuestionRow, raw: StudentAnswer | null): string {
  if (!raw) return '（未作答）';
  switch (question.type) {
    case 'short':
      return String(raw.text ?? '').slice(0, ANSWER_LIMIT) || '（未作答）';
    case 'fill':
      return (raw.blanks ?? []).map((blank, index) => `第 ${index + 1} 空：${blank || '（空）'}`).join('\n').slice(0, ANSWER_LIMIT);
    case 'code':
      return `语言：${raw.language || 'python'}\n代码：\n${String(raw.code ?? '').slice(0, CODE_LIMIT) || '（未作答）'}`;
    default:
      return JSON.stringify(raw).slice(0, ANSWER_LIMIT);
  }
}

function buildTargets(inputs: ManualAnswerInput[]): Target[] {
  const targets: Target[] = [];
  for (const input of inputs) {
    if (!isAnswered(input.raw)) continue;
    if (!input.detail.needsManual) continue;
    const manualItems = input.detail.items.filter((item) => item.manual);
    const baseScore = round2(input.detail.items.filter((item) => !item.manual).reduce((sum, item) => sum + item.score, 0));
    const manualMax = round2(manualItems.reduce((sum, item) => sum + Math.max(0, item.maxScore), 0));
    const aiMaxScore = round2(Math.min(manualMax || input.question.score, Math.max(0, input.question.score - baseScore)));
    if (aiMaxScore <= 0) continue;
    const answer = parseAnswerJson(input.question.answer_json);
    targets.push({
      answerId: input.answerId,
      questionId: input.question.id,
      seq: input.question.seq,
      type: input.question.type,
      questionScore: input.question.score,
      baseScore,
      aiMaxScore,
      detail: input.detail,
      stem: stripTags(input.question.stem_html).replace(/\s+/g, ' ').trim().slice(0, STEM_LIMIT),
      reference: referenceText(input.question, answer),
      studentAnswer: studentAnswerText(input.question, input.raw),
      scopeNote: manualItems.length
        ? `只评价需要人工判断的空，主观部分最高 ${formatScore(aiMaxScore)} 分；其余 ${formatScore(baseScore)} 分已由系统判定。`
        : `整题作答，最高 ${formatScore(aiMaxScore)} 分。`,
    });
  }
  return targets;
}

function parseGradeResponse(text: string): RawGrade[] | null {
  const cleaned = text.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();
  let json: unknown;
  try {
    json = JSON.parse(cleaned);
  } catch {
    const first = cleaned.indexOf('{');
    const last = cleaned.lastIndexOf('}');
    if (first < 0 || last <= first) return null;
    try {
      json = JSON.parse(cleaned.slice(first, last + 1));
    } catch {
      return null;
    }
  }
  const list = Array.isArray(json)
    ? json
    : (json as { grades?: unknown; results?: unknown; items?: unknown })?.grades
      ?? (json as { results?: unknown })?.results
      ?? (json as { items?: unknown })?.items;
  if (!Array.isArray(list)) return null;
  return list.filter((item): item is RawGrade => Boolean(item) && typeof item === 'object' && !Array.isArray(item));
}

function scoreOf(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string') {
    const match = /-?\d+(?:\.\d+)?/.exec(value);
    if (match) {
      const parsed = Number(match[0]);
      return Number.isFinite(parsed) ? parsed : null;
    }
  }
  return null;
}

function targetOfGrade(grade: RawGrade, bySeq: Map<number, Target>, byId: Map<number, Target>): Target | undefined {
  const seq = Number(grade.seq ?? (grade as { questionSeq?: unknown }).questionSeq);
  if (Number.isInteger(seq) && bySeq.has(seq)) return bySeq.get(seq);
  const questionId = Number(grade.questionId ?? grade.id);
  if (Number.isInteger(questionId) && byId.has(questionId)) return byId.get(questionId);
  return undefined;
}

function markAiError(targets: Target[], message: string): void {
  const detail = message.slice(0, 300);
  for (const target of targets) {
    run(
      'UPDATE answers SET auto_detail_json = ? WHERE id = ?',
      JSON.stringify({ ...target.detail, aiError: detail }),
      target.answerId,
    );
  }
}

function applyGrade(target: Target, grade: RawGrade): boolean {
  const rawScore = scoreOf(grade.score ?? (grade as { points?: unknown; grade?: unknown }).points ?? (grade as { grade?: unknown }).grade);
  if (rawScore == null) return false;
  const aiScore = round2(clamp(rawScore, 0, target.aiMaxScore));
  const total = round2(clamp(target.baseScore + aiScore, 0, target.questionScore));
  const comment = typeof grade.comment === 'string' ? grade.comment.trim().slice(0, 500) : '';
  const nextDetail: GradeDetail = {
    ...target.detail,
    items: target.detail.items.filter((item) => !item.manual),
    needsManual: false,
    aiGraded: true,
    aiScore,
    aiBaseScore: target.baseScore,
    aiComment: comment || undefined,
    note: `AI 初评 ${formatScore(total)}/${formatScore(target.questionScore)} 分，可人工调整`,
  };
  delete nextDetail.aiError;
  const ts = nowIso();
  run(
    `UPDATE answers SET auto_score = ?, final_score = COALESCE(final_score, ?),
       auto_detail_json = ?, graded_at = COALESCE(graded_at, ?) WHERE id = ?`,
    total,
    total,
    JSON.stringify(nextDetail),
    ts,
    target.answerId,
  );
  return true;
}

/**
 * 对一份答卷里的主观题做 AI 初评。返回 attempt 状态；任何失败都只写入 aiError，
 * 不抛出异常，避免把已经完成的客观题评分一起回滚。
 */
export async function aiGradeManualAnswers(
  teacherId: number,
  examTitle: string,
  inputs: ManualAnswerInput[],
): Promise<AiGradeOutcome> {
  const targets = buildTargets(inputs);
  if (!targets.length) return { attempted: false, graded: 0 };
  try {
    if (!resolveAiConfig(teacherId)) return { attempted: false, graded: 0 };
  } catch (error) {
    return { attempted: false, graded: 0, error: error instanceof Error ? error.message : 'AI 配置不可用' };
  }

  let graded = 0;
  let lastError: string | undefined;
  for (let offset = 0; offset < targets.length; offset += MAX_BATCH) {
    const batch = targets.slice(offset, offset + MAX_BATCH);
    const bySeq = new Map(batch.map((target) => [target.seq, target]));
    const byId = new Map(batch.map((target) => [target.questionId, target]));
    try {
      const result = await callTeacherModel(
        teacherId,
        [
          { role: 'system', content: SYSTEM_PROMPT },
          {
            role: 'user',
            content: JSON.stringify({
              examTitle,
              gradingInstructions: '请逐题给出初评分。maxScore 是本次需要 AI 评价的分数上限；不要参考学生姓名等个人信息。',
              questions: batch.map((target) => ({
                seq: target.seq,
                type: target.type,
                maxScore: target.aiMaxScore,
                questionMaxScore: target.questionScore,
                alreadyScored: target.baseScore,
                gradingScope: target.scopeNote,
                stem: target.stem,
                referenceAnswer: target.reference,
                studentAnswer: target.studentAnswer,
              })),
            }, null, 2),
          },
        ],
        { temperature: 0.1, maxTokens: AI_MAX_TOKENS, timeoutMs: AI_TIMEOUT_MS },
      );
      const grades = parseGradeResponse(result.text);
      if (!grades) {
        lastError = 'AI 返回的不是约定的评分 JSON，已保留人工评分';
        markAiError(batch, lastError);
        continue;
      }
      const matched = new Set<number>();
      for (const grade of grades) {
        const target = targetOfGrade(grade, bySeq, byId);
        if (!target || matched.has(target.answerId)) continue;
        if (applyGrade(target, grade)) {
          matched.add(target.answerId);
          graded += 1;
        }
      }
      const missing = batch.filter((target) => !matched.has(target.answerId));
      if (missing.length) {
        lastError = 'AI 未返回部分题目的评分，已保留人工评分';
        markAiError(missing, lastError);
      }
    } catch (error) {
      const message = error instanceof AiConfigError
        ? error.message
        : error instanceof Error ? error.message : 'AI 初评失败';
      lastError = message.slice(0, 300);
      markAiError(batch, lastError);
      console.error('[ai-grade]', lastError);
    }
  }
  return { attempted: true, graded, error: lastError };
}
