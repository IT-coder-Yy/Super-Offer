import { useEffect, useRef, useState, type FormEvent } from "react";
import { errorOf, mutate } from "./api";
import { dayOf, dueAt, roundMutation, timeOf, type AgendaItem, type JobEntry } from "./schedule";
import { END_REASONS, STAGES, type InterviewRound, type JobData, type Snapshot, type Stage } from "./types";
import { Dialog, Field, localDateTime } from "./ui";

export type Editor =
  | { kind: "create"; url?: string; profileVersionId?: string; stage?: "saved" | "pending" }
  | { kind: "edit" | "stage" | "confirm"; entry: JobEntry }
  | { kind: "round"; entry: JobEntry; round?: InterviewRound }
  | { kind: "reminder"; entry: JobEntry; item?: AgendaItem; day: string; choices: JobEntry[] };

type Props = {
  editor: Editor;
  state: Snapshot;
  onDirty?: (value: boolean) => void;
  close: () => void;
  saved: (applicationId: string, message: string, date?: string | null) => Promise<void>;
};

const jobFields: [keyof JobData, string][] = [
  ["company", "公司"],
  ["title", "岗位"],
  ["city", "工作城市"],
  ["channel", "招聘渠道"],
  ["batch", "招聘批次"],
  ["jobCode", "岗位编号"],
  ["url", "来源链接"],
];

function ScheduleFields({
  value,
  day = "",
  quick = false,
}: {
  value?: string | null;
  day?: string;
  quick?: boolean;
}) {
  return (
    <>
      <Field label={quick ? "待办日期" : "日期"}>
        <input
          name="date"
          type="date"
          min="0001-01-01"
          max="9999-12-31"
          defaultValue={value ? dayOf(value) : day}
        />
      </Field>
      <Field label={quick ? "待办时间" : "时间"}>
        <input name="time" type="time" defaultValue={timeOf(value || null)} />
      </Field>
    </>
  );
}

function submissionInput(local: string) {
  // Date 默认取回拨前的第一次。按实际偏移差找第二次，再回读本地时间排除跳时和非重复时段。
  const first = new Date(local);
  const tomorrow = new Date(first);
  tomorrow.setDate(first.getDate() + 1);
  const minutes = tomorrow.getTimezoneOffset() - first.getTimezoneOffset();
  const candidates = [first];
  if (minutes > 0) candidates.push(new Date(first.getTime() + minutes * 60000));
  const choices = candidates
    .filter((date) => !isNaN(date.getTime()) && localDateTime(date.toISOString()) === local)
    .map((date) => ({ utc: date.toISOString(), offset: date.getTimezoneOffset() }));
  return { local, choices };
}

function SubmissionTime({ value, markDirty }: { value?: string; markDirty: () => void }) {
  const [{ initial, originalOffset }] = useState(() => {
    const date = new Date(value ?? Date.now());
    return { initial: submissionInput(localDateTime(date.toISOString())), originalOffset: date.getTimezoneOffset() };
  });
  const [{ local, choices }, setInput] = useState(initial);
  const [offset, setOffset] = useState(originalOffset);
  const selected = choices.find((choice) => choice.offset === offset) ?? choices[0];
  const unchanged = value && local === initial.local && selected?.offset === originalOffset;
  return (
    <div className={choices.length === 2 ? "full-width form-grid" : "full-width"}>
      <Field label="实际提交时间" hint="按本地时间填写。计划投递请添加待办。">
        <input
          type="datetime-local"
          required
          defaultValue={initial.local}
          onKeyDown={(e) => {
            // WebView2 重输相同数字时不触发 change，仍需按键入时的时区换算。
            if (e.ctrlKey || e.altKey || e.metaKey || e.nativeEvent.isComposing || !/^\d$/.test(e.key))
              return;
            setInput(submissionInput(e.currentTarget.value));
            markDirty();
          }}
          onChange={(e) => setInput(submissionInput(e.target.value))}
        />
      </Field>
      {!unchanged && <input type="hidden" name="submittedAt" value={selected?.utc ?? ""} />}
      {choices.length === 2 && (
        <Field label="本地时间出现了两次">
          <select value={selected.offset} onChange={(e) => setOffset(Number(e.target.value))}>
            <option value={choices[0].offset}>第一次（时钟回拨前）</option>
            <option value={choices[1].offset}>第二次（时钟回拨后）</option>
          </select>
        </Field>
      )}
    </div>
  );
}

function ApplicationFields({
  editor,
  state,
  markDirty,
}: {
  editor: Extract<Editor, { kind: "edit" | "stage" | "confirm" | "create" }>;
  state: Snapshot;
  markDirty: () => void;
}) {
  const entry = editor.kind === "create" ? undefined : editor.entry;
  const app = entry?.app;
  const initial = editor.kind === "create" ? editor : null;
  const [stage, setStage] = useState<Stage>(app?.stage ?? initial?.stage ?? "saved");
  const stageOnly = editor.kind === "stage";
  return (
    <>
      {!stageOnly &&
        jobFields.map(([key, name]) => (
          <div className={key === "url" ? "full-width" : ""} key={key}>
            <Field label={name}>
              <input
                name={key}
                type={key === "url" ? "url" : "text"}
                required={key === "company" || key === "title"}
                autoFocus={key === "company"}
                defaultValue={entry?.job[key] ?? (key === "url" ? initial?.url : "")}
              />
            </Field>
          </div>
        ))}
      {!stageOnly && (
        <Field label="关联档案版本">
          <select name="version" defaultValue={app?.profileVersionId ?? initial?.profileVersionId ?? ""}>
            <option value="">暂不关联</option>
            {state.profiles.flatMap((p) =>
              [...p.versions].reverse().map((version, i) => (
                <option key={version.id} value={version.id}>
                  {p.name} · V{p.versions.length - i}
                </option>
              )),
            )}
          </select>
        </Field>
      )}
      <Field label="当前阶段">
        <select
          name="stage"
          autoFocus={stageOnly}
          value={stage}
          onChange={(e) => setStage(e.target.value as Stage)}
        >
          {Object.entries(STAGES)
            .filter(([key]) => app || ["saved", "pending"].includes(key))
            .map(([key, name]) => (
              <option key={key} value={key} disabled={key === "applied" && !app?.confirmedSubmittedAt}>
                {name}
              </option>
            ))}
        </select>
      </Field>
      {stage === "closed" && (
        <Field label="结束原因">
          <select name="endReason" required defaultValue={app?.endReason ?? ""}>
            <option value="">请选择</option>
            {Object.entries(END_REASONS).map(([key, name]) => (
              <option key={key} value={key}>
                {name}
              </option>
            ))}
          </select>
        </Field>
      )}
      {!app?.confirmedSubmittedAt && (
        <p className="muted small full-width">在招聘网站实际提交后，请在申请进展里点「确认已提交」。</p>
      )}
      {!stageOnly && app?.confirmedSubmittedAt && (
        <SubmissionTime value={app.confirmedSubmittedAt} markDirty={markDirty} />
      )}
      {!stageOnly && (
        <div className="full-width">
          <Field label="岗位描述 / JD">
            <textarea name="jd" rows={4} defaultValue={entry?.job.jd} />
          </Field>
        </div>
      )}
      {app && !stageOnly && (
        <>
          <div className="full-width">
            <Field label="备注">
              <textarea name="notes" rows={3} defaultValue={app.notes} />
            </Field>
          </div>
          <div className="full-width">
            <Field label="下一步待办" hint="这里编辑最早的一条手动待办，其他待办和面试轮次可在日程里调整。">
              <input name="next" defaultValue={app.nextAction} placeholder="如整理面试问题" />
            </Field>
          </div>
          <ScheduleFields value={app.dueAt} quick />
        </>
      )}
    </>
  );
}

const labels = {
  create: ["新增申请", "保存申请", "申请已保存。"],
  edit: ["编辑申请", "保存申请", "申请已保存。"],
  stage: ["更新阶段", "保存阶段", "阶段已更新。"],
  confirm: ["确认本人已实际提交", "记录已提交", "已记录实际提交，同一申请只统计一次。"],
  round: ["添加面试轮次", "保存轮次", "面试轮次已保存。当前阶段由你单独确认。"],
  reminder: ["添加待办", "添加待办", "待办已保存。"],
};

export function ApplicationEditor({ editor, state, onDirty, close, saved }: Props) {
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [dialog, setDialog] = useState<"discard" | "duplicate" | "delete" | null>(null);
  const [checked, setChecked] = useState(false);
  const form = useRef<HTMLFormElement>(null);
  const errorText = useRef<HTMLParagraphElement>(null);
  const operation = useRef<{ payload: string; id: ReturnType<typeof crypto.randomUUID> } | null>(null);
  const entry = editor.kind === "create" ? undefined : editor.entry;
  const app = entry?.app;
  const round = editor.kind === "round" ? editor.round : undefined;
  const task = editor.kind === "reminder" ? editor.item : undefined;
  const [name, button, message] = labels[editor.kind];
  const title = round ? "编辑面试轮次" : task ? "编辑待办" : name;

  useEffect(() => {
    onDirty?.(dirty || busy);
    return () => onDirty?.(false);
  }, [dirty, busy, onDirty]);
  useEffect(() => {
    if (error) errorText.current?.scrollIntoView({ block: "nearest" });
  }, [error]);

  const markDirty = () => setDirty(true);
  const cancel = () => (dirty ? setDialog("discard") : close());
  async function save(event?: FormEvent, action?: "duplicate" | "delete") {
    event?.preventDefault();
    if (!form.current || busy) return;
    const values = new FormData(form.current);
    const field = (key: string) => String(values.get(key) ?? "");
    const owner = { applicationId: app?.id, expectedRevision: app?.revision };
    let mutation: Record<string, unknown>;
    let day: string | null | undefined;
    setBusy(true);
    setDialog(null);
    setError("");
    try {
      // 未改动时省略字段，只有输入了不存在的本地时间才会传空值。
      const submittedAt = values.get("submittedAt") ?? undefined;
      if (submittedAt === "") throw new Error("本地日历上没有这个时间，请重新选择。");
      switch (editor.kind) {
        case "confirm":
          mutation = {
            kind: "confirm_submitted",
            id: app!.id,
            expectedRevision: app!.revision,
            confirmed: checked,
            submittedAt,
          };
          break;
        case "round":
          mutation = roundMutation(
            editor.entry.app,
            {
              title: field("title").trim(),
              scheduledAt:
                round && field("scheduledAt") === localDateTime(round.scheduledAt)
                  ? round.scheduledAt
                  : new Date(field("scheduledAt")).toISOString(),
              location: field("location"),
              notes: field("notes"),
              completed: values.has("completed"),
            },
            round?.id ?? null,
          );
          day = field("scheduledAt").slice(0, 10);
          break;
        case "reminder": {
          if (action === "delete" && task) {
            mutation = { kind: "delete_reminder", id: task.id, ...owner };
            break;
          }
          const dest = editor.choices.find((choice) => choice.app.id === field("application"))!.app;
          mutation = {
            kind: "save_reminder",
            id: task?.id ?? null,
            title: field("title").trim(),
            dueAt: dueAt(field("date"), field("time"), task?.dueAt),
            completed: task?.completed ?? false,
            applicationId: task ? app!.id : dest.id,
            expectedRevision: task ? app!.revision : dest.revision,
            moveTo: task && dest.id !== app!.id ? { id: dest.id, expectedRevision: dest.revision } : null,
          };
          day = field("date") || null;
          break;
        }
        default: {
          const stageOnly = editor.kind === "stage";
          const job = stageOnly
            ? entry!.job
            : {
                ...Object.fromEntries(jobFields.map(([key]) => [key, field(key).trim()])),
                jd: field("jd"),
              };
          const fields = {
            job,
            stage: field("stage"),
            profileVersionId: stageOnly ? app!.profileVersionId : field("version") || null,
          };
          mutation = app
            ? {
                kind: "update_application",
                ...fields,
                id: app.id,
                expectedRevision: app.revision,
                endReason: field("endReason") || null,
                submittedAt,
                notes: stageOnly ? app.notes : field("notes"),
                nextAction:
                  stageOnly || field("next") === app.nextAction ? app.nextAction : field("next").trim(),
                dueAt: stageOnly ? app.dueAt : dueAt(field("date"), field("time"), app.dueAt),
              }
            : { kind: "create_application", ...fields, duplicateAcknowledged: action === "duplicate" };
        }
      }
      // 回执或后续刷新丢失时，重试同一次保存，避免新建两份记录。
      const payload = JSON.stringify(mutation);
      if (operation.current?.payload !== payload) operation.current = { payload, id: crypto.randomUUID() };
      const result = await mutate(state, mutation, operation.current.id);
      await saved(result.applicationId ?? app!.id, action === "delete" ? "待办已删除。" : message, day);
    } catch (e) {
      const known = errorOf(e);
      if (known.code === "DUPLICATE_CONFIRMATION") setDialog("duplicate");
      else setError(e instanceof Error ? e.message : known.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <Dialog
        title={title}
        wide={editor.kind === "create" || editor.kind === "edit"}
        busy={busy}
        onCancel={cancel}
        actions={
          <>
            {task && (
              <button className="danger-text" disabled={busy} onClick={() => setDialog("delete")}>
                删除待办
              </button>
            )}
            <button className="secondary" disabled={busy} onClick={cancel}>
              取消
            </button>
            <button
              className="primary"
              form="job-editor"
              type="submit"
              disabled={busy || (editor.kind === "confirm" && !checked)}
            >
              {task ? "保存修改" : button}
            </button>
          </>
        }
      >
        {entry && editor.kind !== "reminder" && (
          <p className="editor-context">
            {entry.job.company} · {entry.job.title}
          </p>
        )}
        <form ref={form} id="job-editor" onChange={markDirty} onSubmit={save}>
          <fieldset className="form-grid" disabled={busy}>
            {editor.kind === "confirm" ? (
              <>
                <p className="muted full-width">
                  请填写在招聘网站完成最终提交的时间。保存官网草稿不会算作投递。
                </p>
                <SubmissionTime markDirty={markDirty} />
                <label className="check full-width">
                  <input type="checkbox" checked={checked} onChange={(e) => setChecked(e.target.checked)} />
                  我已在招聘网站完成最终提交
                </label>
              </>
            ) : editor.kind === "round" ? (
              <>
                <div className="full-width">
                  <Field label="轮次名称">
                    <input
                      autoFocus
                      name="title"
                      required
                      defaultValue={round?.title}
                      placeholder="如技术一面"
                    />
                  </Field>
                </div>
                <div className="full-width">
                  <Field label="面试时间">
                    <input
                      name="scheduledAt"
                      type="datetime-local"
                      required
                      defaultValue={localDateTime(round?.scheduledAt ?? null)}
                    />
                  </Field>
                </div>
                <div className="full-width">
                  <Field label="地点或会议链接">
                    <input name="location" defaultValue={round?.location} />
                  </Field>
                </div>
                <div className="full-width">
                  <Field label="轮次备注">
                    <textarea name="notes" rows={3} defaultValue={round?.notes} />
                  </Field>
                </div>
                <label className="check full-width">
                  <input name="completed" type="checkbox" defaultChecked={round?.completed} />
                  此轮面试已完成
                </label>
              </>
            ) : editor.kind === "reminder" ? (
              <>
                <div className="full-width">
                  <Field label="关联申请">
                    <select name="application" required defaultValue={app!.id}>
                      {editor.choices.map(({ job, app, number }) => (
                        <option value={app.id} key={app.id}>
                          {job.company} · {job.title}　#{number}
                        </option>
                      ))}
                    </select>
                  </Field>
                </div>
                <div className="full-width">
                  <Field label="待办内容">
                    <input
                      autoFocus
                      name="title"
                      required
                      defaultValue={task?.title}
                      placeholder="如准备技术二面"
                    />
                  </Field>
                </div>
                <ScheduleFields value={task?.dueAt} day={task ? "" : editor.day} />
                <p className="muted small full-width">不填时间表示全天。日期也留空时，可在全部日程中查看。</p>
              </>
            ) : (
              <ApplicationFields editor={editor} state={state} markDirty={markDirty} />
            )}
          </fieldset>
        </form>
        {error && (
          <p ref={errorText} className="notice error" role="alert">
            {error}
          </p>
        )}
      </Dialog>
      {dialog && (
        <Dialog
          busy={busy}
          onCancel={() => setDialog(null)}
          title={
            dialog === "discard"
              ? "编辑尚未保存"
              : dialog === "delete"
                ? "删除这条待办？"
                : "核对疑似重复申请"
          }
          actions={
            <>
              <button className="secondary" onClick={() => setDialog(null)}>
                返回编辑
              </button>
              <button
                className="primary"
                onClick={() => (dialog === "discard" ? close() : void save(undefined, dialog))}
              >
                {dialog === "discard" ? "放弃修改" : dialog === "delete" ? "确认删除" : "确认是独立申请"}
              </button>
            </>
          }
        >
          <p>
            {dialog === "discard"
              ? "放弃后，本次修改会丢失。"
              : dialog === "delete"
                ? `将删除「${task?.title}」，保留申请和进展记录。`
                : "已有相同公司、岗位与批次的申请。请核对渠道，确认后将分别保留两份记录。"}
          </p>
        </Dialog>
      )}
    </>
  );
}
