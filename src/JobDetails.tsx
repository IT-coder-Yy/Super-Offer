import { useState } from "react";
import type { Editor } from "./ApplicationEditor";
import { Icon, IconButton } from "./Icons";
import { Postmark } from "./Postmark";
import { FIELD_GROUPS } from "./profile-fields";
import { dayOf, when, type AgendaItem, type JobEntry } from "./schedule";
import {
  END_REASONS,
  STAGES,
  type ApplicationEvent,
  type Fields,
  type ProfileVersion,
  type Snapshot,
  type Stage,
} from "./types";
import { Dialog, formatDate } from "./ui";

const inks = ["#9b452c", "#38675b", "#74568b", "#34678d", "#925e18", "#994661"];

export function CompanyMark({ company }: { company: string }) {
  const name = company.trim();
  const index = Array.from(name).reduce((n, char) => (31 * n + char.codePointAt(0)!) % 997, 0) % inks.length;
  const initials = /^[a-zA-Z0-9]{2}/.test(name) ? name.slice(0, 2).toUpperCase() : Array.from(name)[0];
  return (
    <span aria-hidden="true" className="company-mark" style={{ color: inks[index] }}>
      {initials}
    </span>
  );
}

export function profileFor(state: Snapshot, id: string | null) {
  if (!id) return null;
  for (const profile of state.profiles) {
    const i = profile.versions.findIndex((v) => v.id === id);
    if (i >= 0) return { version: profile.versions[i], name: `${profile.name} · V${i + 1}` };
  }
  return null;
}

export function ProfileSnapshot({ version, state }: { version: ProfileVersion; state: Snapshot }) {
  const asset = state.assets.find((a) => a.id === version.data.resumeAssetId);
  return (
    <div className="profile-snapshot">
      <p className="muted">保存于 {formatDate(version.createdAt)} · 只读版本</p>
      <p>
        配套简历　{asset ? asset.name + (asset.status === "available" ? "" : "（副本不可用）") : "未关联"}
      </p>
      {FIELD_GROUPS.map((group) => {
        const value = version.data[group.key];
        const rows: Fields[] = (Array.isArray(value) ? value : [value]).filter(
          (row) => row && Object.values(row).some((v) => v?.trim()),
        );
        if (!rows.length) return null;
        return (
          <section key={group.key}>
            <h3>{group.label}</h3>
            {rows.map((row, i) => (
              <dl key={i}>
                {Object.entries(row)
                  .filter(([, v]) => v.trim())
                  .map(([key, val]) => (
                    <div key={key}>
                      <dt>{group.fields.find((f) => f.key === key)?.label || key}</dt>
                      <dd>{val}</dd>
                    </div>
                  ))}
              </dl>
            ))}
          </section>
        );
      })}
    </div>
  );
}

function describeEvent(event: ApplicationEvent, state: Snapshot) {
  const { kind, detail, jobSnapshotId, profileVersionId } = event;
  const job = state.jobs.find((j) => j.id === jobSnapshotId)?.data;
  const stage = STAGES[detail.stage as Stage];
  const title = String(detail.title ?? "");
  const profile = profileFor(state, profileVersionId);
  switch (kind) {
    case "created":
      return ["收录岗位", `${stage || "已保存"}${profile ? " · 关联档案「" + profile.name + "」" : ""}`];
    case "submitted":
      return ["已确认投递", `本人确认已通过${job?.channel || "招聘渠道"}提交申请。`];
    case "updated": {
      const before = STAGES[detail.previousStage as Stage];
      const reason = END_REASONS[detail.endReason as keyof typeof END_REASONS];
      return [
        before && before !== stage ? `${before} → ${stage}` : "更新申请",
        reason
          ? "结束原因 · " + reason
          : [job?.company, job?.title, profile?.name].filter(Boolean).join(" · "),
      ];
    }
    case "interview":
      return [
        detail.completed ? "已完成 · " + title : "安排面试 · " + title,
        [formatDate(event.occurredAt), detail.location, detail.notes].filter(Boolean).join(" · "),
      ];
    case "reminder_added":
      return ["添加待办", title];
    case "reminder_updated":
      return ["调整待办", title];
    case "reminder_completed":
      return ["完成待办", title];
    case "reminder_reopened":
      return ["恢复待办", title];
    case "reminder_moved":
      return ["待办已移至其他申请", title];
    case "reminder_removed":
      return ["删除待办", title];
    default:
      return ["更新记录", title];
  }
}

function Timeline({ state, id }: { state: Snapshot; id: string }) {
  const dateOf = (event: ApplicationEvent) =>
    event.kind === "submitted" ? event.occurredAt : event.recordedAt;
  const events = state.events
    .filter((e) => e.applicationId === id)
    .reverse()
    .sort((a, b) => Date.parse(dateOf(b)) - Date.parse(dateOf(a)));
  return (
    <ol className="milestones">
      {events.map((event) => {
        const [headline, memo] = describeEvent(event, state);
        const stamp = dateOf(event);
        return (
          <li className="milestone" key={event.id}>
            <time dateTime={stamp} title={formatDate(stamp)}>
              {dayOf(stamp).slice(5).replace("-", ".")}
            </time>
            <span className="thread">
              <i>
                <Icon name="check" size={11} weight={2.5} />
              </i>
            </span>
            <span className="col">
              <b>{headline}</b>
              {memo && <small>{memo}</small>}
            </span>
          </li>
        );
      })}
    </ol>
  );
}

type Props = {
  entry: JobEntry;
  state: Snapshot;
  next?: AgendaItem;
  today: string;
  hasPrevious: boolean;
  hasNext: boolean;
  onStep: (delta: number) => void;
  onEdit: (editor: Editor) => void;
  onReminder: (item?: AgendaItem) => void;
  onPrepare: (id: string) => void;
  onList: () => void;
};

export function JobDetails({
  entry,
  state,
  next,
  today,
  hasPrevious,
  hasNext,
  onStep,
  onEdit,
  onReminder,
  onPrepare,
  onList,
}: Props) {
  const [tab, setTab] = useState(0);
  const [snapshot, setSnapshot] = useState(false);
  const { app, job } = entry;
  const sent = app.confirmedSubmittedAt;
  const profile = profileFor(state, app.profileVersionId);
  const rounds = state.interviews
    .filter((r) => r.applicationId === app.id)
    .sort((a, b) => Date.parse(a.scheduledAt) - Date.parse(b.scheduledAt));
  const edit = () => onEdit({ kind: "edit", entry });
  const materials = () => (profile ? setSnapshot(true) : edit());
  const interview = app.stage === "interview" || !!next?.round;
  return (
    <section className="paper-work" aria-label="申请明细">
      <header className="paper-tools">
        <IconButton icon="inbox" className="small-screen" label="返回申请列表" onClick={onList} />
        <span className="file-num">申请　 /　 No. {String(entry.number).padStart(3, "0")}</span>
        <span className="spacer" />
        <IconButton icon="up" label="上一份申请" disabled={!hasPrevious} onClick={() => onStep(-1)} />
        <IconButton icon="down" label="下一份申请" disabled={!hasNext} onClick={() => onStep(1)} />
        <em />
        <button className="ghost" onClick={edit}>
          <Icon name="edit" size={16} />
          编辑申请
        </button>
      </header>
      <div className="scroll-paper">
        <article className="letter">
          <div className="stationery">
            <div className="letter-intro">
              <div className="row letter-company">
                <CompanyMark company={job.company} />
                <b className="cut" title={job.company}>
                  {job.company}
                </b>
                <span className={`stage-label ${app.stage}`}>{STAGES[app.stage]}</span>
              </div>
              <h1 title={job.title}>{job.title}</h1>
              <div className="meta">
                {job.city && (
                  <span>
                    <Icon name="pin" size={14} />
                    {job.city}
                  </span>
                )}
                {job.batch && (
                  <span>
                    <Icon name="brief" size={14} />
                    {job.batch}
                  </span>
                )}
                {job.channel && (
                  <span>
                    <Icon name="send" size={14} />
                    {job.channel}
                  </span>
                )}
                {!(job.city || job.batch || job.channel) && (
                  <span>
                    <Icon name="cal" size={14} />
                    收录于 {formatDate(app.createdAt, false)}
                  </span>
                )}
              </div>
            </div>
            <Postmark date={dayOf(sent || app.createdAt)} />
          </div>
          <div className="job-tabs" role="group" aria-label="申请信息">
            {["申请进展", "岗位描述", "材料与笔记"].map((name, i) => (
              <button
                key={name}
                aria-pressed={tab === i}
                className={tab === i ? "chosen" : ""}
                onClick={() => setTab(i)}
              >
                {name}
              </button>
            ))}
          </div>
          {tab === 0 ? (
            <section className="progress-content">
              {next ? (
                <div className="ticket">
                  <span className="ticket-date">
                    {next.day ? (
                      <>
                        <small>{Number(next.day.slice(5, 7))} 月</small>
                        <b>{next.day.slice(-2)}</b>
                      </>
                    ) : (
                      <Icon name="cal" size={26} />
                    )}
                  </span>
                  <span className="ticket-divider" />
                  <button className="col ticket-body" onClick={() => onReminder(next)} title={next.title}>
                    <small>下一步 · {when(next, today)}</small>
                    <strong>{next.title}</strong>
                  </button>
                  <span className="spacer" />
                  {interview ? (
                    <button className="primary" onClick={() => onPrepare(app.id)}>
                      准备面试
                      <Icon name="arrow" size={16} />
                    </button>
                  ) : (
                    <button className="secondary" onClick={() => onReminder(next)}>
                      <Icon name="edit" size={15} />
                      调整待办
                    </button>
                  )}
                </div>
              ) : (
                <div className="attached row">
                  <Icon name="clock" size={20} />
                  <span>{app.endReason ? "已结束 · " + END_REASONS[app.endReason] : "还没有安排下一步"}</span>
                  <span className="spacer" />
                  {app.stage === "closed" ? (
                    <button className="secondary" onClick={edit}>
                      编辑记录
                    </button>
                  ) : (
                    <button className="secondary" onClick={() => onReminder()}>
                      <Icon name="plus" />
                      添加待办
                    </button>
                  )}
                </div>
              )}
              <div className="block-head time-head">
                <h3>进展时间线</h3>
                <span className="spacer" />
                <button className="ghost" onClick={() => onEdit({ kind: "stage", entry })}>
                  <Icon name="plus" size={16} />
                  更新阶段
                </button>
              </div>
              <Timeline id={app.id} state={state} />
              <div className="block-head round-head">
                <h3>面试轮次{rounds.length > 0 && " · " + rounds.length}</h3>
                <span className="spacer" />
                {(!interview || !next) && (
                  <button className="ghost" onClick={() => onPrepare(app.id)}>
                    准备面试
                  </button>
                )}
                <button className="ghost" onClick={() => onEdit({ kind: "round", entry })}>
                  <Icon name="plus" size={16} />
                  添加轮次
                </button>
              </div>
              {rounds.map((r) => (
                <button
                  key={r.id}
                  className="round-row"
                  onClick={() => onEdit({ kind: "round", entry, round: r })}
                >
                  <Icon name={r.completed ? "checkCircle" : "cal"} />
                  <span className="cut">{r.title}</span>
                  <time>{formatDate(r.scheduledAt)}</time>
                  <small>{r.completed ? "已完成" : "待完成"}</small>
                  <Icon name="edit" size={15} />
                </button>
              ))}
            </section>
          ) : tab === 1 ? (
            <section className="reading">
              <h3>岗位信息</h3>
              <dl>
                {[
                  ["公司", job.company],
                  ["岗位", job.title],
                  ["城市", job.city],
                  ["渠道", job.channel],
                  ["批次", job.batch],
                  ["编号", job.jobCode],
                  ["阶段", STAGES[app.stage]],
                  ["链接", job.url],
                ].map(([name, value]) => (
                  <div key={name}>
                    <dt>{name}</dt>
                    <dd>{value || "未填写"}</dd>
                  </div>
                ))}
              </dl>
              <h3>岗位描述</h3>
              <p>{job.jd || "还没有填写岗位描述。"}</p>
              <button className="secondary" onClick={edit}>
                <Icon name="edit" size={15} />
                编辑岗位
              </button>
            </section>
          ) : (
            <section className="reading">
              <h3>关联的档案版本</h3>
              <div className="attached row">
                <Icon name="docs" size={21} />
                <b className="cut">{profile?.name || "未关联档案"}</b>
                <span className="spacer" />
                <button className="secondary" onClick={materials}>
                  {profile ? "查看版本" : "关联档案"}
                </button>
              </div>
              <h3>岗位笔记</h3>
              <p>{app.notes || "暂时没有笔记。"}</p>
              <button className="secondary" onClick={edit}>
                <Icon name="edit" size={15} />
                编辑笔记
              </button>
            </section>
          )}
        </article>
      </div>
      <footer className="paper-foot">
        {sent ? (
          <span title={formatDate(sent)}>
            <Icon name="checkCircle" size={15} />
            {dayOf(sent).replaceAll("-", ".")} 本人确认已投
          </span>
        ) : (
          <button className="confirm-action" onClick={() => onEdit({ kind: "confirm", entry })}>
            <Icon name="checkCircle" size={16} />
            确认已提交
          </button>
        )}
        <span className="spacer" />
        <button onClick={materials} title={profile?.name}>
          <Icon name="docs" size={15} />
          <b className="cut">{profile?.name || "关联档案"}</b>
          <Icon name="right" size={13} />
        </button>
      </footer>
      {profile && snapshot && (
        <Dialog
          title={profile.name}
          wide
          onCancel={() => setSnapshot(false)}
          actions={
            <button className="secondary" onClick={() => setSnapshot(false)}>
              关闭
            </button>
          }
        >
          <ProfileSnapshot version={profile.version} state={state} />
        </Dialog>
      )}
    </section>
  );
}
