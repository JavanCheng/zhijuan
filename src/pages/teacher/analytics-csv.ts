import type { AnalyticsPayload, ExamRosterRow, SubmissionStatus } from '../../../shared/types';

function csvCell(value: string | number): string {
  let text = String(value ?? '');
  // Treat user-entered cells as text, not spreadsheet formulas.
  if (typeof value === 'string' && (/^[\s\uFEFF]*[=+\-@＝＋－＠]/u.test(text) || /^[\t\r\n]/.test(text))) text = "'" + text;
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

const STATUS_LABEL: Record<SubmissionStatus | 'not_started', string> = {
  not_started: '未开始',
  in_progress: '作答中',
  submitted: '待批改',
  grading: '评分中',
  graded: '已评',
  discarded: '未收卷',
};

function rosterStatus(row: ExamRosterRow): string {
  if (row.status === 'graded' && row.needsReview > 0) return '已评（待校准）';
  return STATUS_LABEL[row.status];
}

export function filteredAnalyticsCsv({ exam, roster, students }: Pick<AnalyticsPayload, 'exam' | 'roster' | 'students'>): string {
  const header = ['考试', '成绩状态', '班级', '学号', '姓名', '作答状态', '得分', '满分', '得分率(%)', '总排名', '班级排名', '作答数', '待校准'];
  const gradedById = new Map(students.map((student) => [student.id, student]));
  const rows = roster.map((row) => {
    const graded = gradedById.get(row.studentId);
    const rate = graded && exam.totalScore > 0 ? Math.round((graded.score / exam.totalScore) * 1000) / 10 : '';
    return [
      exam.title,
      exam.resultsPublished ? '已发布' : '未发布',
      row.className ?? '未分班',
      row.studentNo,
      row.studentName,
      rosterStatus(row),
      graded?.score ?? '',
      exam.totalScore,
      rate,
      graded?.rank ?? '',
      graded ? `${graded.classRank}/${graded.classSize}` : '',
      graded?.answered ?? row.answered,
      row.needsReview,
    ];
  });
  return `\uFEFF${[header, ...rows].map((row) => row.map(csvCell).join(',')).join('\r\n')}`;
}
