// 前后端共用的类型定义。任何评分规则、题型字段的改动都应先改这里。

export type Role = 'admin' | 'teacher' | 'student';

export type QuestionType = 'single' | 'multiple' | 'truefalse' | 'fill' | 'short' | 'code';

export const QUESTION_TYPE_LABEL: Record<QuestionType, string> = {
  single: '单选题',
  multiple: '多选题',
  truefalse: '判断题',
  fill: '填空题',
  short: '简答题',
  code: '代码题',
};

/** 可由客观判分器自动判分的题型；代码题需有计分测试点。简答题不在此列，走 AI 初评或教师评分。 */
export const AUTO_GRADED: QuestionType[] = ['single', 'multiple', 'truefalse', 'fill', 'code'];

export type ExamStatus = 'draft' | 'published' | 'closed';
export type SubmissionStatus = 'in_progress' | 'submitted' | 'grading' | 'graded' | 'discarded';

export interface Option {
  key: string;
  text: string;
  /** 选项文字之外的图片（Word / AI 导入的图示），站内媒体地址。 */
  images?: string[];
}

/**
 * 客观题答案。各字段都向后兼容：老数据只带 kind + 主体字段。
 * - choice.missedDeduct：漏选扣分（每个漏选扣多少分），不填表示必须全对。
 * - fill.blankScores：逐空分值（缺省按满分平均分配）。
 * - fill.manualBlanks：该空「言之有理即给分」，需人工复核；配置 AI 时可先给初评分。
 */
export type AnswerSpec =
  | { kind: 'choice'; keys: string[]; missedDeduct?: number }
  | { kind: 'bool'; value: boolean }
  | { kind: 'fill'; blanks: string[][]; blankScores?: number[]; manualBlanks?: boolean[] }
  | { kind: 'reference'; text: string }
  | { kind: 'none' };

/** 大题（材料题）分组：综合题一 / 综合题二…，材料只展示一次，小题挂在组下。 */
export interface QuestionSection {
  /** 0 起的组序号，与 ParsedQuestion.sectionIndex 对应 */
  index: number;
  /** 中文序号或数字，用于和参考答案对齐：'一' / '1' */
  key: string;
  /** 展示用标题：'综合题一' */
  title: string;
  /** 该大题声明分值，如 23 */
  score: number | null;
  /** 材料正文（HTML，可含图片/表格） */
  html: string;
}

export interface CodeSpec {
  languages: string[];
  starterCode: string;
  timeLimitMs: number;
  /** 预留字段：当前执行器尚未强制内存上限 */
  memoryLimitMb: number;
}

export interface TestCase {
  id: number;
  seq: number;
  stdin: string;
  expectedStdout: string;
  score: number;
  visible: boolean;
}

/** 教师视角：含答案与全部测试点 */
export interface QuestionTeacher {
  id: number;
  seq: number;
  type: QuestionType;
  stemHtml: string;
  score: number;
  options: Option[];
  answer: AnswerSpec | null;
  explanationHtml: string | null;
  codeSpec: CodeSpec | null;
  testCases: TestCase[];
  /** 所属大题序号（对应 ExamDetailTeacher.sections[].index），null 表示独立题目 */
  sectionIndex: number | null;
  /** 需要人工复核（简答、无测试点的代码题、含「言之有理」空的填空题）；配置 AI 时可先初评 */
  needsManual: boolean;
}

/** 学生视角：绝不下发答案与隐藏测试点 */
export interface QuestionStudent {
  id: number;
  seq: number;
  type: QuestionType;
  stemHtml: string;
  score: number;
  options: Option[];
  blanks: number;
  codeSpec: { languages: string[]; starterCode: string; timeLimitMs: number } | null;
  sampleCases: { stdin: string; expectedStdout: string; label: string }[];
  sectionIndex: number | null;
}

export interface StudentAnswer {
  key?: string;
  keys?: string[];
  value?: boolean;
  blanks?: string[];
  text?: string;
  language?: string;
  code?: string;
}

export interface ExamSummary {
  id: number;
  title: string;
  description: string;
  status: ExamStatus;
  durationMin: number;
  startAt: string | null;
  endAt: string | null;
  resultsPublished: boolean;
  totalScore: number;
  questionCount: number;
  createdAt: string;
}

export type ExamAudienceInput = { type: 'classes'; classIds: number[] } | { type: 'school' };

export interface ExamAudience {
  type: 'legacy' | 'school' | 'classes';
  classIds: number[];
  studentCount: number;
}

/**
 * 考试进度口径：批改列表、进度条、监控与发布门槛共用。
 * - expected / notStarted：历史考试没有发布快照时为 null；
 * - discarded 草稿保留在作答记录中，不计入 submitted；它已占用应考名额，因此不再算作 notStarted；
 * - needsReview 使用 reviewRequired 且 final_score IS NULL，AI 初评成功后不再计入。
 */
export interface ExamProgress {
  expected: number | null;
  notStarted: number | null;
  inProgress: number;
  submitted: number;
  grading: number;
  failed: number;
  needsReview: number;
  finalized: number;
}

export interface ExamListItemTeacher extends ExamSummary {
  audience: ExamAudience | null;
  progress: ExamProgress;
  submissionCount: number;
  gradedCount: number;
  pendingCount: number;
  reviewCount: number;
}

export interface ExamDetailTeacher extends ExamSummary {
  audience: ExamAudience | null;
  progress: ExamProgress;
  questions: QuestionTeacher[];
  sections: QuestionSection[];
  submissionCount: number;
  /** 从试卷库复用的来源；没有来源时，考试发布后会自动沉淀为试卷资产 */
  paper: PaperLink | null;
}

export interface ImportIssue {
  level: 'error' | 'warn';
  message: string;
}

export interface ParsedQuestion {
  seq: number;
  type: QuestionType;
  stemHtml: string;
  score: number;
  options: Option[];
  answer: AnswerSpec;
  explanationHtml: string | null;
  codeSpec: CodeSpec | null;
  testCases: { stdin: string; expectedStdout: string; score: number; visible: boolean }[];
  issues: ImportIssue[];
  sectionIndex: number | null;
  needsManual: boolean;
}

export interface ImportResult {
  title: string | null;
  questions: ParsedQuestion[];
  sections: QuestionSection[];
  counts: { total: number; errors: number; warnings: number; totalScore: number };
  notes: string[];
}

export interface GradeItem {
  label: string;
  ok: boolean;
  score: number;
  maxScore: number;
  expected?: string;
  got?: string;
  note?: string;
  visible?: boolean;
  /** 这一项需要人工判断（例如「言之有理即给分」的填空），AI 初评时会单独处理 */
  manual?: boolean;
}

export interface GradeDetail {
  note?: string;
  items: GradeItem[];
  needsManual?: boolean;
  runtimeError?: string;
  /** 主观题由教师配置的 AI 给出初评分；最终分已写入 answers.final_score，可人工修改 */
  aiGraded?: boolean;
  aiScore?: number;
  aiBaseScore?: number;
  aiComment?: string;
  aiError?: string;
}

export interface AnswerTeacher {
  id: number;
  questionId: number;
  raw: StudentAnswer | null;
  autoScore: number | null;
  autoDetail: GradeDetail | null;
  finalScore: number | null;
  comment: string | null;
  gradedAt: string | null;
}

export interface SubmissionRow {
  id: number;
  studentId: number;
  studentName: string;
  studentNo: string;
  classId: number | null;
  className: string | null;
  status: SubmissionStatus;
  autoScore: number | null;
  finalScore: number | null;
  submittedAt: string | null;
  answered: number;
  gradingFailed?: boolean;
  needsReview: number;
  /** 这份答卷中由 AI 初评的题目数；用于列表提示，不阻塞发布 */
  aiGraded: number;
  questionCount: number;
}

export type ExamRosterStatus = SubmissionStatus | 'not_started';

/** 批改台的应考名单：包含已开始与尚未开始的学生，id 为空表示还没有 submission。 */
export interface ExamRosterRow extends Omit<SubmissionRow, 'id' | 'status'> {
  id: number | null;
  status: ExamRosterStatus;
}

export interface SubmissionDetailTeacher extends SubmissionRow {
  examId: number;
  examTitle: string;
  examTotalScore: number;
  questions: QuestionTeacher[];
  sections: QuestionSection[];
  answers: AnswerTeacher[];
  totalAutoScore: number;
}

export interface StudentExamPage {
  exam: ExamSummary & { teacherName: string };
  submission: {
    id: number;
    status: SubmissionStatus;
    startedAt: string;
    submittedAt: string | null;
    deadlineAt: string | null;
  };
  questions: QuestionStudent[];
  sections: QuestionSection[];
  answers: Record<string, StudentAnswer>;
}

export interface StudentResultPage {
  exam: ExamSummary;
  submission: {
    id: number;
    status: SubmissionStatus;
    submittedAt: string | null;
  };
  resultsPublished: boolean;
  score: number | null;
  totalScore: number;
  questions: Array<{
    id: number;
    seq: number;
    type: QuestionType;
    stemHtml: string;
    score: number;
    options: Option[];
    finalScore: number | null;
    comment: string | null;
    answer: AnswerSpec | null;
    explanationHtml: string | null;
    raw: StudentAnswer | null;
    sectionIndex: number | null;
  }>;
  sections: QuestionSection[];
}

/* ── 班级与学情看板 ───────────────────────────────────── */

export interface ClassInfo {
  id: number;
  name: string;
  grade: string | null;
  studentCount: number;
}

export interface StudentInfo {
  id: number;
  name: string;
  studentNo: string;
  classId: number | null;
  className: string | null;
}

export interface AnalyticsExamOption {
  id: number;
  title: string;
  status: ExamStatus;
  totalScore: number;
  questionCount: number;
  /** 已完成评分（graded）的人数；不是已交人数。 */
  gradedCount: number;
  resultsPublished: boolean;
  startAt: string | null;
  endAt: string | null;
  createdAt: string;
}

export interface AnalyticsMeta {
  exams: AnalyticsExamOption[];
  classes: ClassInfo[];
  students: StudentInfo[];
}

export interface ScoreBucket {
  label: string;
  min: number;
  max: number;
  count: number;
}

export interface AnalyticsScopeClass {
  id: number;
  name: string;
  expected: number;
}

export interface AnalyticsScope {
  /** 本场应考班级 / 学生快照，不随之后的调班变化。 */
  classes: AnalyticsScopeClass[];
  students: StudentInfo[];
}

export interface AnalyticsAttendance {
  expected: number;
  notStarted: number;
  inProgress: number;
  /** 已交：submitted / grading / graded，不包含 discarded。 */
  submitted: number;
  /** 已交待批改：评分流程尚未结束。 */
  grading: number;
  failed: number;
  graded: number;
  needsReview: number;
  finalized: number;
  discarded: number;
  /** 未交：未开始 + 结束考试时未收卷。 */
  unsubmitted: number;
  submitRate: number;
}

export interface ClassAnalytics {
  id: number;
  name: string;
  expected: number;
  submitted: number;
  graded: number;
  needsReview: number;
  avg: number;
  max: number;
  min: number;
  passRate: number;
  excellentRate: number;
  buckets: number[];
}

export interface StudentAnalytics {
  id: number;
  submissionId: number;
  name: string;
  studentNo: string;
  classId: number | null;
  className: string | null;
  score: number;
  totalScore: number;
  rank: number;
  classRank: number;
  classSize: number;
  answered: number;
  questionCount: number;
  needsReview: number;
  submittedAt: string | null;
  questionScores: (number | null)[];
}

export interface QuestionOptionAnalytics {
  key: string;
  text: string;
  images?: string[];
  count: number;
  rate: number;
  correct: boolean;
}

export interface QuestionAnalytics {
  id: number;
  seq: number;
  type: QuestionType;
  score: number;
  avgScore: number;
  scoreRate: number;
  fullRate: number;
  zeroRate: number;
  /** 有实质作答的人数（空字符串 / 空数组不计）。 */
  answered: number;
  unanswered: number;
  unansweredRate: number;
  sectionIndex: number | null;
  sectionTitle: string | null;
  stemHtml: string;
  options: Option[];
  answer: AnswerSpec | null;
  explanationHtml: string | null;
  /** 客观题的选项选择分布；其他题型为 null。 */
  optionStats: QuestionOptionAnalytics[] | null;
}

export interface SectionAnalytics {
  index: number | null;
  title: string;
  questionCount: number;
  totalScore: number;
  avgScore: number;
  scoreRate: number;
}

export interface TrendPoint {
  examId: number;
  title: string;
  date: string;
  avg: number;
  max: number;
  min: number;
  participants: number;
}

export interface TypeAnalytics {
  type: QuestionType;
  label: string;
  totalScore: number;
  avgScore: number;
  rate: number;
}

export interface ClassTrend {
  id: number;
  name: string;
  points: TrendPoint[];
}

export interface AnalyticsPayload {
  exam: AnalyticsExamOption & { description: string; durationMin: number; paper: PaperLink | null };
  filters: { classIds: number[]; studentIds: number[] };
  /** 本场应考范围（未被当前筛选裁剪），用于筛选器和空状态。 */
  scope: AnalyticsScope;
  /** 当前筛选后的完整应考名单，含未开始、待批改、已评等状态。 */
  roster: ExamRosterRow[];
  attendance: AnalyticsAttendance;
  kpi: {
    /** 已评答卷数；所有成绩统计都以它为分母。 */
    graded: number;
    avg: number;
    max: number;
    min: number;
    passRate: number;
    excellentRate: number;
    passCount: number;
    excellentCount: number;
    avgCompletionRate: number;
  };
  distribution: ScoreBucket[];
  classes: ClassAnalytics[];
  students: StudentAnalytics[];
  questions: QuestionAnalytics[];
  sectionSummary: SectionAnalytics[];
  typeSummary: TypeAnalytics[];
  trend: TrendPoint[];
  classTrend: ClassTrend[];
  generatedAt: string;
}

export interface StudentProfileQuestion {
  id: number;
  seq: number;
  type: QuestionType;
  score: number;
  maxScore: number;
  classAvg: number;
}

export interface StudentProfileExam {
  examId: number;
  title: string;
  status: ExamStatus;
  totalScore: number;
  score: number;
  classAvg: number;
  classRank: number;
  classSize: number;
  submittedAt: string | null;
}

export interface StudentProfile {
  student: StudentInfo;
  summary: {
    taken: number;
    avg: number;
    best: number;
    worst: number;
    latestRank: number | null;
    latestClassSize: number;
    latestDelta: number | null;
  };
  exams: StudentProfileExam[];
  latest: {
    examId: number;
    title: string;
    totalScore: number;
    score: number;
    classAvg: number;
    classRank: number;
    classSize: number;
    questions: StudentProfileQuestion[];
  } | null;
}

/* ── 班级与学生名册 ───────────────────────────────────── */

export interface ManagedClass {
  id: number;
  name: string;
  grade: string | null;
  sortOrder: number;
  activeCount: number;
  inactiveCount: number;
  totalCount: number;
}

export interface ManagedStudent {
  id: number;
  name: string;
  studentNo: string;
  classId: number | null;
  className: string | null;
  isActive: boolean;
  createdAt: string;
  submissionCount: number;
}

export interface RosterOverview {
  classes: ManagedClass[];
  students: ManagedStudent[];
  totalStudents: number;
  activeStudents: number;
  inactiveStudents: number;
  unassignedStudents: number;
}

export interface RosterIssue {
  sheet: string;
  row: number;
  level: 'error' | 'warning';
  message: string;
}

export interface RosterImportSummary {
  rowsRead: number;
  classesCreated: number;
  studentsCreated: number;
  studentsUpdated: number;
  studentsReactivated: number;
}

export interface RosterImportResult {
  ok: boolean;
  summary: RosterImportSummary;
  errors: RosterIssue[];
  warnings: RosterIssue[];
}

/* ── 管理员：教师账号 ─────────────────────────────────── */

export type TeacherPasswordState = 'default' | 'custom' | 'unknown';

export interface ChangeTeacherPasswordRequest {
  currentPassword: string;
  newPassword: string;
}

export interface ChangeTeacherPasswordResult {
  ok: true;
}

export interface ManagedTeacher {
  id: number;
  /** 已绑定时为手机号，仅未绑定的历史账号仍可使用旧用户名。 */
  username: string;
  name: string;
  phone: string | null;
  /** 仅表示密码来源。仅 default 状态的密码可由已知手机号推导。 */
  passwordState: TeacherPasswordState;
  isActive: boolean;
  createdAt: string;
  examCount: number;
  submissionCount: number;
}

export interface TeacherOverview {
  teachers: ManagedTeacher[];
  total: number;
  active: number;
  inactive: number;
  withExams: number;
  examCount: number;
}

export type AdminTeacherAction =
  | 'create_teacher'
  | 'update_teacher'
  | 'enable_teacher'
  | 'disable_teacher'
  | 'reset_teacher_password'
  | 'delete_teacher'
  | 'batch_enable_teacher'
  | 'batch_disable_teacher'
  | 'batch_delete_teacher';

export interface AdminRecentAction {
  id: number;
  action: AdminTeacherAction;
  actorName: string | null;
  teacherName: string | null;
  affectedCount?: number;
  createdAt: string;
}

export interface AdminWorkbench {
  missingPhoneCount: number;
  recentActions: AdminRecentAction[];
}

export interface DeleteTeacherResult {
  ok: boolean;
  deleted: boolean;
  purgedExams: number;
}

export interface BatchTeacherResult {
  ok: boolean;
  affected: number;
  deleted: number;
  purgedExams: number;
}

/* ── 试卷资产 ─────────────────────────────────────────── */

export interface PaperLink {
  id: number;
  title: string;
  version: number;
}

export interface PaperListItem {
  id: number;
  title: string;
  subject: string;
  grade: string;
  description: string;
  tags: string[];
  currentVersion: number;
  questionCount: number;
  totalScore: number;
  usageCount: number;
  lastUsedAt: string | null;
  usages: PaperUsageLink[];
  createdAt: string;
  updatedAt: string;
}

export interface PaperVersionMeta {
  id: number;
  version: number;
  note: string;
  questionCount: number;
  totalScore: number;
  createdAt: string;
}

/** 试卷列表里直接展示 / 跳转的考试使用记录。 */
export interface PaperUsageLink {
  examId: number;
  examTitle: string;
  examStatus: ExamStatus;
  version: number;
  createdAt: string;
}

export interface PaperUsageItem extends PaperUsageLink {
  studentCount: number;
}

export interface PaperDetail extends PaperListItem {
  questions: QuestionTeacher[];
  sections: QuestionSection[];
  versions: PaperVersionMeta[];
  usages: PaperUsageItem[];
}

/* ── 教学资源 ─────────────────────────────────────────── */

export type ResourceCategory = 'exam' | 'roster' | 'sample' | 'other';

export interface TeachingResource {
  id: number;
  title: string;
  category: ResourceCategory;
  description: string;
  fileName: string;
  fileExt: string;
  mimeType: string;
  sizeBytes: number;
  builtin: boolean;
  downloadCount: number;
  isActive: boolean;
  uploaderName: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ResourceOverview {
  resources: TeachingResource[];
  total: number;
  totalDownloads: number;
  builtinCount: number;
  uploadCount: number;
}
