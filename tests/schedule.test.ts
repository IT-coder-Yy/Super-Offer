import assert from "node:assert/strict";
import test from "node:test";
import {
  agenda,
  dayOf,
  dueAt,
  indexJobs,
  shiftDay,
  timeOf,
  toggleMutation,
  weekOf,
} from "../src/schedule.ts";
import { filterApplications, stageCounts } from "../src/dashboard.ts";
import { emptyJob, type Application, type Snapshot, type Stage } from "../src/types.ts";

const entry = (id: string, stage: Stage): Application => ({
  id,
  stage,
  jobSnapshotId: "job-" + id,
  revision: 7,
  endReason: stage === "closed" ? "joined" : null,
  profileVersionId: null,
  confirmedSubmittedAt: null,
  nextAction: "旧下一步",
  dueAt: null,
  notes: "",
  createdAt: "2026-12-10T00:00:00+08:00",
  updatedAt: "2026-12-18T12:30:00+08:00",
});

function sample(): Snapshot {
  const applications = [
    entry("a", "saved"),
    entry("b", "pending"),
    entry("c", "interview"),
    entry("d", "closed"),
  ];
  return {
    contractVersion: 4,
    schemaVersion: 4,
    revision: 1,
    datasetId: "fixture",
    applications,
    profiles: [],
    providers: [],
    tasks: [],
    events: [],
    assets: [],
    jobs: applications.map((app) => ({
      id: app.jobSnapshotId,
      createdAt: app.createdAt,
      data: {
        ...emptyJob(),
        company: "测试" + app.id,
        title: "工程师",
        city: app.id === "d" ? "深圳" : "上海",
      },
    })),
    reminders: [
      { id: "1", applicationId: "c", title: "未定", dueAt: null, completed: false },
      { id: "2", applicationId: "c", title: "准备简历", dueAt: "2026-12-11", completed: true },
      { id: "3", applicationId: "c", title: "材料", dueAt: "2026-12-13", completed: false },
      {
        id: "4",
        applicationId: "c",
        title: "寄出材料",
        dueAt: dueAt("2026-12-13", "11:00"),
        completed: false,
      },
      { id: "5", applicationId: "d", title: "已结束", dueAt: "2026-12-10", completed: false },
    ],
    interviews: [
      {
        id: "r",
        applicationId: "c",
        title: "一面",
        location: "线上",
        notes: "准备演示",
        scheduledAt: dueAt("2026-12-12", "14:30")!,
        completed: false,
      },
    ],
  };
}

test("周视图以周一开始，跨月跨年、闰日和全天日期都按本地日历计算", () => {
  assert.equal(shiftDay("2028-02-28", 1), "2028-02-29");
  assert.deepEqual(weekOf("2027-01-03"), [
    "2026-12-28",
    "2026-12-29",
    "2026-12-30",
    "2026-12-31",
    "2027-01-01",
    "2027-01-02",
    "2027-01-03",
  ]);
  assert.equal(dayOf("2026-12-12"), "2026-12-12");
  assert.equal(dueAt("2026-12-12", ""), "2026-12-12");
  assert.equal(dueAt("", ""), null);
  assert.throws(() => dueAt("", "23:59"));
  assert.throws(() => dueAt("2026-02-29", "10:00"));
  const time = dueAt("2026-12-12", "00:15")!;
  assert.equal(dayOf(time), "2026-12-12");
  assert.equal(timeOf(time), "00:15");
  const precise = time.replace(":00.000Z", ":41.234Z");
  assert.equal(dueAt(dayOf(precise), timeOf(precise), precise), precise);
});

test("搜索或日期改变统计范围，选择阶段只改变明细", () => {
  const state = sample();
  const filters = { query: " 上海 ", dateField: "createdAt" as const, stage: "", from: "", to: "" };
  const counts = stageCounts(filterApplications(state, filters));
  assert.deepEqual(counts, {
    saved: 1,
    pending: 1,
    applied: 0,
    assessment: 0,
    interview: 1,
    offer: 0,
    closed: 0,
  });
  for (const [stage, total] of Object.entries(counts)) {
    assert.equal(filterApplications(state, { ...filters, stage }).length, total);
    assert.deepEqual(stageCounts(filterApplications(state, filters)), counts);
  }
  assert.equal(filterApplications(state, { ...filters, from: "2026-12-11" }).length, 0);
  Object.assign(state.jobs[0].data, { batch: "秋招", channel: "官网" });
  for (const query of ["秋招 官网", " 官网   秋招 "])
    assert.deepEqual(filterApplications(state, { ...filters, query }), [state.applications[0]]);
  assert.deepEqual(filterApplications(state, { ...filters, query: "秋招 深圳" }), []);
});

test("日程把同一岗位的面试和待办排序，排除已结束的申请，完成面试保留地点和备注", () => {
  const state = sample();
  const { rows, next } = agenda(state, indexJobs(state));
  assert.deepEqual(
    rows.map((item) => item.id),
    ["2", "r", "3", "4", "1"],
  );
  assert.equal(next.get("c")?.title, "一面");
  const action = toggleMutation(next.get("c")!);
  assert.deepEqual(action, {
    kind: "save_interview",
    ...state.interviews[0],
    completed: true,
    expectedRevision: 7,
  });
  state.interviews[0].completed = true;
  const upcoming = agenda(state, indexJobs(state)).next.get("c")!;
  assert.equal(upcoming.title, "材料");
  assert.equal(toggleMutation(upcoming).kind, "save_reminder");
  assert.equal(toggleMutation(rows[0]).completed, false);
  state.reminders[2].completed = true;
  assert.equal(agenda(state, indexJobs(state)).next.get("c")?.title, "寄出材料");
  state.reminders[3].completed = true;
  assert.equal(agenda(state, indexJobs(state)).next.get("c")?.title, "未定");
});
