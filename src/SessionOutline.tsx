import { CompanyMark, profileFor } from "./JobDetails";
import { Icon } from "./Icons";
import type { InterviewSession } from "./s3-types";
import type { Snapshot } from "./types";

export function SessionOutline({ session, state }: { session: InterviewSession; state: Snapshot }) {
  const job = state.jobs.find((j) => j.id === session.jobSnapshotId)?.data;
  const profile = profileFor(state, session.profileVersionId);
  const questions = session.turns.filter((t) => !t.followUp);
  const move = (id: string) => {
    const target = document.getElementById("turn-" + id);
    target?.scrollIntoView({ block: "start" });
    target?.focus({ preventScroll: true });
  };
  return (
    <aside className="session-outline" aria-label="本场信息">
      <div className="paper-card">
        <h3>{job ? "关联岗位" : "目标方向"}</h3>
        <div className="session-role">
          {job?.company ? <CompanyMark company={job.company} /> : <Icon name="brief" />}
          <div>
            <b>{job?.company || session.role}</b>
            {job?.title && <p>{job.title}</p>}
          </div>
        </div>
        <dl>
          <div>
            <dt>档案版本</dt>
            <dd>{profile?.name || "未选用"}</dd>
          </div>
          <div>
            <dt>项目材料</dt>
            <dd>{session.sources.length ? session.sources.length + " 个版本" : "未选用"}</dd>
          </div>
          <div>
            <dt>反馈时机</dt>
            <dd>{session.mode === "practice" ? "每组题后" : "整场结束"}</dd>
          </div>
        </dl>
        {session.focus && <p className="session-focus">本场重点　{session.focus}</p>}
      </div>
      <div className="paper-card">
        <div className="section-title">
          <h3>本场题目</h3>
          <small>
            已出 {questions.length} / {session.questionCount}
          </small>
        </div>
        {!questions.length && <p className="muted">开始后，可在这里回看每道题和追问。</p>}
        <div className="turn-index">
          {session.turns.map((turn) => (
            <button
              key={turn.id}
              aria-current={turn === session.turns.at(-1) ? "step" : undefined}
              title={turn.question}
              onClick={() => move(turn.id)}
            >
              <small>
                {String(turn.mainNumber).padStart(2, "0")}
                {turn.followUp ? "." + turn.followUp : ""}
              </small>
              <span className="cut">{turn.question}</span>
              {turn.answer && <Icon name="check" size={14} />}
            </button>
          ))}
        </div>
      </div>
      <small>
        {session.provider
          ? session.provider.name + " / " + session.provider.model
          : "本地题目，尚未关联聊天服务"}
      </small>
    </aside>
  );
}
