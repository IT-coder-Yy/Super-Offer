import type { Application, InterviewRound, JobData, Reminder, Snapshot } from "./types.ts";

export type JobEntry = { app: Application; job: JobData; number: number };
export type AgendaItem = Reminder & {
  entry: JobEntry;
  round?: InterviewRound;
  day: string;
  time: string;
};

export function indexJobs(state: Snapshot) {
  const jobs = new Map(state.jobs.map((j) => [j.id, j.data]));
  const entries = new Map<string, JobEntry>();
  state.applications.forEach((app, index) => {
    const job = jobs.get(app.jobSnapshotId);
    if (job) entries.set(app.id, { app, job, number: index + 1 });
  });
  return entries;
}

const pad = (n: number) => String(n).padStart(2, "0");

// 全天事项用本地日历上的日期。只有带时区的时刻才需要换算。
export function dayOf(value: string | Date) {
  if (typeof value === "string" && value.length === 10) return value;
  const date = new Date(value);
  return `${String(date.getFullYear()).padStart(4, "0")}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

export function timeOf(value: string | null) {
  if (!value || value.length === 10) return "";
  const date = new Date(value);
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function dueAt(day: string, time: string, original?: string | null) {
  if (time && !day) throw new Error("请为这个时间选择日期。");
  if (!day || !time) return day || null;
  if (original && dayOf(original) === day && timeOf(original) === time) return original;
  const value = new Date(`${day}T${time}`);
  if (isNaN(value.getTime()) || dayOf(value) !== day || timeOf(value.toISOString()) !== time)
    throw new Error("本地日历上没有这个时间，请重新选择。");
  return value.toISOString();
}

export function shiftDay(day: string, offset: number) {
  const date = new Date(`${day}T12:00:00`);
  date.setDate(date.getDate() + offset);
  return dayOf(date);
}

export function weekOf(day: string) {
  const weekday = new Date(`${day}T12:00:00`).getDay();
  const start = (weekday + 6) % 7;
  return Array.from({ length: 7 }, (_, i) => shiftDay(day, i - start));
}

export const shortDay = (day: string) => `${Number(day.slice(5, 7))}/${day.slice(-2)}`;

export function dayLabel(day: string, today: string) {
  if (!day) return "时间未定";
  if (day === today) return "今天";
  if (day === shiftDay(today, 1)) return "明天";
  if (day === shiftDay(today, -1)) return "昨天";
  return day.slice(0, 4) === today.slice(0, 4) ? shortDay(day) : day.replaceAll("-", "/");
}

export function when(item: AgendaItem, today: string) {
  return [dayLabel(item.day, today), item.time || (item.day && "全天")].filter(Boolean).join(" ");
}

export function agenda(state: Snapshot, entries: Map<string, JobEntry>) {
  const rows: AgendaItem[] = [];
  function append(task: Reminder, round?: InterviewRound) {
    const entry = entries.get(task.applicationId);
    if (!entry || entry.app.stage === "closed") return;
    rows.push({ ...task, entry, round, day: task.dueAt ? dayOf(task.dueAt) : "", time: timeOf(task.dueAt) });
  }
  for (const task of state.reminders ?? []) append(task);
  for (const round of state.interviews) append({ ...round, dueAt: round.scheduledAt }, round);
  rows.sort(
    (a, b) =>
      (a.day || "z").localeCompare(b.day || "z") ||
      a.time.localeCompare(b.time) ||
      (a.time && b.time ? Date.parse(a.dueAt!) - Date.parse(b.dueAt!) : 0),
  );
  const next = new Map<string, AgendaItem>();
  for (const item of rows) {
    if (!item.completed && !next.has(item.applicationId)) next.set(item.applicationId, item);
  }
  return { rows, next };
}

export function roundMutation(
  app: Application,
  round: Omit<InterviewRound, "id" | "applicationId">,
  id: string | null,
) {
  return {
    kind: "save_interview",
    id,
    applicationId: app.id,
    expectedRevision: app.revision,
    title: round.title,
    scheduledAt: round.scheduledAt,
    location: round.location,
    notes: round.notes,
    completed: round.completed,
  };
}

export function toggleMutation(item: AgendaItem) {
  const { app } = item.entry;
  if (item.round) return roundMutation(app, { ...item.round, completed: !item.completed }, item.id);
  return {
    kind: "save_reminder",
    id: item.id,
    applicationId: app.id,
    expectedRevision: app.revision,
    title: item.title,
    dueAt: item.dueAt,
    completed: !item.completed,
  };
}
