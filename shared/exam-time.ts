/** 考试截止时间：取「开始作答 + 时长」与考试结束时间中更早的一个。 */
export function examDeadline(startedAt: string, durationMin: number, endAt: string | null): string {
  const start = new Date(startedAt).getTime();
  const byDuration = start + durationMin * 60_000;
  const byEnd = endAt ? new Date(endAt).getTime() : null;
  const value = byEnd ? Math.min(byDuration, byEnd) : byDuration;
  return new Date(value).toISOString();
}
