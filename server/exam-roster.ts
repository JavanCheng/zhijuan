import { all, get } from './db.ts';
import { reviewRequired } from './grading/review.ts';
import type { ExamRosterRow, SubmissionStatus } from '../shared/types.ts';

interface RosterDbRow {
  submission_id: number | null;
  submission_status: SubmissionStatus | null;
  student_id: number;
  student_name: string;
  student_no: string | null;
  class_id: number | null;
  class_name: string | null;
  auto_score: number | null;
  final_score: number | null;
  submitted_at: string | null;
  answered: number;
  grading_failed: number | null;
  ai_graded: number;
}

/** 批改台 / 学情看板共用的完整应考名单：含未开始学生，班级按发布快照。 */
export function loadExamRoster(examId: number, questionCount: number): ExamRosterRow[] {
  const reviewRows = all<{ submission_id: number; n: number }>(
    `SELECT a.submission_id, COUNT(*) AS n
     FROM answers a JOIN questions q ON q.id = a.question_id
     WHERE q.exam_id = ? AND a.final_score IS NULL
       AND ${reviewRequired}
     GROUP BY a.submission_id`,
    examId,
  );
  const reviewMap = new Map(reviewRows.map((row) => [row.submission_id, row.n]));

  const selection = `s.id AS submission_id, s.status AS submission_status, s.auto_score, s.final_score, s.submitted_at,
    (SELECT COUNT(*) FROM answers a WHERE a.submission_id = s.id AND a.raw_json IS NOT NULL) AS answered,
    (SELECT gt.status = 'failed' FROM grading_tasks gt WHERE gt.submission_id = s.id ORDER BY gt.id DESC LIMIT 1) AS grading_failed,
    (SELECT COUNT(*) FROM answers a WHERE a.submission_id = s.id AND json_valid(a.auto_detail_json)
       AND COALESCE(json_extract(a.auto_detail_json, '$.aiGraded'), 0) = 1) AS ai_graded`;
  const hasAudience = Boolean(get('SELECT 1 FROM exam_audiences WHERE exam_id = ?', examId));

  const rows = hasAudience
    ? all<RosterDbRow>(
      `SELECT ep.student_id,
         COALESCE(u.name, '学生 #' || ep.student_id) AS student_name,
         COALESCE(u.student_no, '') AS student_no,
         ep.class_id, ep.class_name,
         ${selection}
       FROM exam_participants ep
       LEFT JOIN users u ON u.id = ep.student_id
       LEFT JOIN submissions s ON s.exam_id = ep.exam_id AND s.student_id = ep.student_id
       WHERE ep.exam_id = ?
       ORDER BY ep.class_name, u.student_no, ep.student_id`,
      examId,
    )
    : all<RosterDbRow>(
      `SELECT u.id AS student_id, u.name AS student_name, COALESCE(u.student_no, '') AS student_no,
         u.class_id, c.name AS class_name,
         ${selection}
       FROM users u
       LEFT JOIN classes c ON c.id = u.class_id
       LEFT JOIN submissions s ON s.exam_id = ? AND s.student_id = u.id
       WHERE u.role = 'student' AND (u.is_active = 1 OR s.id IS NOT NULL)
       ORDER BY c.name, u.student_no`,
      examId,
    );

  return rows.map((row): ExamRosterRow => ({
    id: row.submission_id,
    studentId: row.student_id,
    studentName: row.student_name,
    studentNo: row.student_no ?? '',
    classId: row.class_id,
    className: row.class_name,
    status: row.submission_status ?? 'not_started',
    autoScore: row.auto_score,
    finalScore: row.final_score,
    submittedAt: row.submitted_at,
    answered: row.answered,
    gradingFailed: row.submission_status != null && row.submission_status !== 'graded' && Boolean(row.grading_failed),
    needsReview: row.submission_status === 'graded' && row.submission_id != null ? reviewMap.get(row.submission_id) ?? 0 : 0,
    aiGraded: row.submission_status === 'graded' && row.submission_id != null ? row.ai_graded : 0,
    questionCount,
  }));
}
