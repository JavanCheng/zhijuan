import { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import type { ExamDetailTeacher, ExamRosterRow } from '../../../shared/types';
import { scoreText } from '../../format';
import './exam-monitor.css';

interface ExamMonitorProps {
  exam: ExamDetailTeacher;
  activeRows: ExamRosterRow[];
  activeAverageAnswered: number;
  submittedAverageCompletion: number;
}

function completionRate(row: ExamRosterRow): number {
  return Math.round((row.answered / Math.max(1, row.questionCount)) * 100);
}

export function ExamMonitor({
  exam,
  activeRows,
  activeAverageAnswered,
  submittedAverageCompletion,
}: ExamMonitorProps) {
  const { progress } = exam;
  const expected = progress.expected;
  const submitted = progress.submitted;
  const active = progress.inProgress;
  const receivedPct = expected ? Math.min(100, Math.round((submitted / expected) * 100)) : null;
  const liveListRef = useRef<HTMLDivElement | null>(null);
  const paused = useRef(false);
  const scrollDrag = useRef<{ startY: number; startScrollTop: number } | null>(null);
  const [scrollbar, setScrollbar] = useState({ visible: false, thumbTop: 0, thumbHeight: 0 });
  const syncScrollbar = useCallback(() => {
    const node = liveListRef.current;
    if (!node || node.clientHeight <= 0) {
      setScrollbar({ visible: false, thumbTop: 0, thumbHeight: 0 });
      return;
    }
    const maxScroll = node.scrollHeight - node.clientHeight;
    if (maxScroll <= 1) {
      setScrollbar({ visible: false, thumbTop: 0, thumbHeight: 0 });
      return;
    }
    const thumbHeight = Math.max(24, Math.round((node.clientHeight / node.scrollHeight) * node.clientHeight));
    const thumbTop = Math.round((node.scrollTop / maxScroll) * Math.max(0, node.clientHeight - thumbHeight));
    setScrollbar({ visible: true, thumbTop, thumbHeight });
  }, []);

  function startScrollDrag(event: ReactPointerEvent<HTMLDivElement>) {
    const node = liveListRef.current;
    if (!node) return;
    const maxScroll = node.scrollHeight - node.clientHeight;
    if (maxScroll <= 1) return;
    const rect = event.currentTarget.getBoundingClientRect();
    const clickY = event.clientY - rect.top;
    if (clickY < scrollbar.thumbTop || clickY > scrollbar.thumbTop + scrollbar.thumbHeight) {
      const ratio = Math.min(1, Math.max(0, (clickY - scrollbar.thumbHeight / 2) / Math.max(1, rect.height - scrollbar.thumbHeight)));
      node.scrollTop = ratio * maxScroll;
    }
    scrollDrag.current = { startY: event.clientY, startScrollTop: node.scrollTop };
    event.currentTarget.setPointerCapture(event.pointerId);
    event.preventDefault();
  }

  function moveScrollDrag(event: ReactPointerEvent<HTMLDivElement>) {
    if (!scrollDrag.current || !liveListRef.current) return;
    const node = liveListRef.current;
    const maxScroll = node.scrollHeight - node.clientHeight;
    const trackHeight = event.currentTarget.clientHeight;
    const ratio = (event.clientY - scrollDrag.current.startY) / Math.max(1, trackHeight - scrollbar.thumbHeight);
    node.scrollTop = Math.min(maxScroll, Math.max(0, scrollDrag.current.startScrollTop + ratio * maxScroll));
  }

  function endScrollDrag() {
    scrollDrag.current = null;
  }
  const sortedActiveRows = [...activeRows].sort((a, b) =>
    completionRate(b) - completionRate(a)
    || b.answered - a.answered
    || a.studentName.localeCompare(b.studentName, 'zh-CN'));
  const ringRadius = 48;
  const ringCircumference = 2 * Math.PI * ringRadius;
  const ringProgress = expected ? Math.min(1, submitted / expected) : 0;
  const ringDash = ringCircumference * ringProgress;
  const live = exam.status === 'published' && !exam.resultsPublished;
  const statusTitle = exam.resultsPublished
    ? '成绩已发布'
    : exam.status === 'closed'
      ? '考试已结束'
      : live ? '考试进行中' : '考试准备中';
  useEffect(() => {
    if (!live || activeRows.length <= 4) return;
    const timer = window.setInterval(() => {
      const node = liveListRef.current;
      if (!node || paused.current) return;
      const maxScroll = node.scrollHeight - node.clientHeight;
      if (maxScroll <= 1) return;
      const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      if (node.scrollTop >= maxScroll - 2) {
        node.scrollTo({ top: 0, behavior: reduced ? 'auto' : 'smooth' });
      } else {
        node.scrollTo({ top: Math.min(maxScroll, node.scrollTop + node.clientHeight), behavior: reduced ? 'auto' : 'smooth' });
      }
    }, 30_000);
    return () => window.clearInterval(timer);
  }, [activeRows.length, live]);

  useEffect(() => {
    syncScrollbar();
    const node = liveListRef.current;
    if (!node) return;
    const observer = new ResizeObserver(syncScrollbar);
    observer.observe(node);
    return () => observer.disconnect();
  }, [activeRows.length, live, syncScrollbar]);

  return (
    <section className="exam-monitor" aria-label="考试进度">
      <header className="exam-monitor-head">
        <div className="exam-monitor-title">
          <span className={`exam-live-dot${live ? ' is-live' : ''}`} aria-hidden />
          <span>{statusTitle}</span>
          {live ? <span className="exam-live-refresh">实时更新</span> : null}
        </div>
        <div className="exam-monitor-meta">
          <span>应考 <strong>{expected ?? '—'}</strong> 人</span>
          <span>应收 <strong>{expected ?? '—'}</strong> 份</span>
          <span>共 <strong>{exam.questionCount}</strong> 题</span>
        </div>
      </header>

      <div className="exam-monitor-body">
        <div className="exam-monitor-ring-wrap">
          <div
            className="exam-progress-ring"
            role="img"
            aria-label={`已收 ${submitted} 份，应考 ${expected ?? '未知'} 人`}
          >
            <svg className="exam-ring-svg" viewBox="0 0 120 120" aria-hidden>
              <circle className="exam-ring-track" cx="60" cy="60" r={ringRadius} />
              {ringProgress > 0 ? (
                ringProgress >= 0.999 ? (
                  <circle className="exam-ring-value is-full" cx="60" cy="60" r={ringRadius} />
                ) : (
                  <circle
                    className="exam-ring-value"
                    cx="60"
                    cy="60"
                    r={ringRadius}
                    strokeDasharray={`${ringDash} ${ringCircumference - ringDash}`}
                    transform="rotate(-90 60 60)"
                  />
                )
              ) : null}
            </svg>
            <div className="exam-ring-center">
              <strong>{submitted}{expected != null ? <span>/{expected}</span> : null}</strong>
              <small>已收试卷</small>
              {receivedPct != null ? <em>{receivedPct}%</em> : null}
            </div>
          </div>
        </div>

        <div className="exam-monitor-metrics">
          <div className="exam-metric">
            <span className="exam-metric-label"><i className="is-waiting" aria-hidden />未开始</span>
            <strong className="exam-metric-value">
              {progress.notStarted ?? '—'}<small>人</small>
            </strong>
            <span className="exam-metric-hint">还没进入考试</span>
          </div>
          <div className="exam-metric">
            <span className="exam-metric-label"><i className="is-active" aria-hidden />答题中</span>
            <strong className="exam-metric-value">
              {active}<small>人</small>
            </strong>
            <span className="exam-metric-hint">
              {active
                ? <>平均已答 <strong>{scoreText(activeAverageAnswered, 1)}</strong> / {exam.questionCount} 题</>
                : '暂无学生正在作答'}
            </span>
          </div>
          <div className="exam-metric">
            <span className="exam-metric-label"><i className="is-done" aria-hidden />已交卷</span>
            <strong className="exam-metric-value">
              {submitted}<small>份</small>
            </strong>
            <span className="exam-metric-hint">
              {submitted ? (
                <>
                  <span>平均完成度 <strong>{submittedAverageCompletion}%</strong></span>
                  <span className="exam-metric-sub">
                    已定分 {progress.finalized} / {submitted}
                    {progress.needsReview ? ` · 待人工 ${progress.needsReview}` : ''}
                  </span>
                </>
              ) : '还没有人交卷'}
            </span>
          </div>
        </div>

        {live ? (
          <div className="exam-live-panel">
            <div className="exam-live-panel-head">
              <span>
                正在作答
                {sortedActiveRows.length > 4 ? <small className="exam-live-cycle">30 秒轮巡</small> : null}
              </span>
              <b>{active} 人</b>
            </div>
            {sortedActiveRows.length ? (
              <div className="exam-live-list-wrap" onMouseEnter={() => { paused.current = true; }} onMouseLeave={() => { paused.current = false; }}>
                <div
                  className="exam-live-list"
                  ref={liveListRef}
                  tabIndex={0}
                  role="list"
                  aria-label="正在作答学生，按完成度从高到低排列"
                  onScroll={syncScrollbar}
                  onFocus={() => { paused.current = true; }}
                  onBlur={() => { paused.current = false; }}
                >
                  {sortedActiveRows.map((row) => (
                    <div className="exam-live-row" key={row.id ?? row.studentId} role="listitem">
                      <span className="exam-live-name" title={row.studentName}>{row.studentName}</span>
                      <span className="exam-live-count">{row.answered}/{row.questionCount}</span>
                      <span className="exam-live-bar" aria-hidden>
                        <i style={{ width: `${completionRate(row)}%` }} />
                      </span>
                    </div>
                  ))}
                </div>
                {scrollbar.visible ? (
                  <div
                    className="exam-live-scrollbar"
                    onPointerDown={startScrollDrag}
                    onPointerMove={moveScrollDrag}
                    onPointerUp={endScrollDrag}
                    onPointerCancel={endScrollDrag}
                  >
                    <i style={{ height: scrollbar.thumbHeight, transform: `translateY(${scrollbar.thumbTop}px)` }} />
                  </div>
                ) : null}
              </div>
            ) : (
              <div className="exam-live-empty">
                {submitted > 0 && progress.notStarted === 0 ? '所有学生都已交卷。' : '暂无学生正在作答，等待学生进入考试。'}
              </div>
            )}
          </div>
        ) : (
          <div className="exam-live-panel">
            <div className="exam-live-panel-head">
              <span>评分进度</span>
              <b>{progress.finalized} / {submitted}</b>
            </div>
            <div className="exam-live-scorebar" aria-hidden>
              <i style={{ width: `${submitted ? (progress.finalized / submitted) * 100 : 0}%` }} />
            </div>
            <div className="exam-live-summary">
              <span>待人工 <strong>{progress.needsReview}</strong></span>
              <span>评分中 <strong>{progress.grading}</strong></span>
              <span>异常 <strong>{progress.failed}</strong></span>
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
