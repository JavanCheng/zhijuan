import type { ImportResult, QuestionSection, QuestionTeacher } from '../../../shared/types';

/** 把解析预览转换成可编辑题目；真正的 id 仍由保存接口统一生成。 */
export function questionsFromImport(result: ImportResult): QuestionTeacher[] {
  return result.questions.map((question, index) => ({
    id: index + 1,
    seq: index + 1,
    type: question.type,
    stemHtml: question.stemHtml,
    score: question.score,
    options: question.options,
    answer: question.answer,
    explanationHtml: question.explanationHtml,
    codeSpec: question.codeSpec,
    testCases: question.testCases.map((testCase, testIndex) => ({
      ...testCase,
      id: testIndex + 1,
      seq: testIndex + 1,
    })),
    sectionIndex: question.sectionIndex,
    needsManual: question.needsManual,
  }));
}

/** 统一整理保存试卷内容时的请求体；试卷新版本 / 编辑页共用。 */
export function paperContentPayload(questions: QuestionTeacher[], sections: QuestionSection[]) {
  return {
    questions: questions.map((question) => ({
      type: question.type,
      stemHtml: question.stemHtml,
      score: question.score,
      options: question.options,
      answer: question.answer,
      explanationHtml: question.explanationHtml,
      codeSpec: question.codeSpec,
      testCases: question.testCases.map((testCase) => ({
        stdin: testCase.stdin,
        expectedStdout: testCase.expectedStdout,
        score: testCase.score,
        visible: testCase.visible,
      })),
      sectionIndex: question.sectionIndex,
      needsManual: question.needsManual,
    })),
    sections,
  };
}

/** 与考试手动新增题目保持一致的人工复核判定。 */
export function questionNeedsManual(question: { type: string; answer: { kind: string; manualBlanks?: boolean[] } | null }): boolean {
  if (question.type === 'short' || question.type === 'code') return true;
  return question.answer?.kind === 'fill' && Boolean(question.answer.manualBlanks?.some(Boolean));
}
