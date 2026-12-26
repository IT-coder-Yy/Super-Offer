import { useEffect, useRef, useState } from "react";
import { errorOf, mutate, request } from "./api";
import { ApplicationEditor, type Editor } from "./ApplicationEditor";
import { profileFor } from "./JobDetails";
import { FIELD_GROUPS, materializeSelection } from "./profile-fields";
import {
  type Fields,
  type ModelTask,
  type ProfileData,
  type Workspace,
} from "./types";
import type {
  BrowserField,
  BrowserState,
  BrowserStatus,
  BrowserTarget,
} from "./browser-types";
import { Dialog, Field, formatDate } from "./ui";
import {
  BrowserChoices,
  ConnectDrawing,
  DisplayChoice,
} from "./BrowserChoices";
import { BrandMark, Icon } from "./Icons";
import "./browser.css";

interface Props {
  workspace: Workspace;
  reload: () => Promise<Workspace>;
  notify: (message: string, error?: boolean) => void;
  onDirty: (dirty: boolean) => void;
  onProfiles: () => void;
  profileSelection?: { versionId: string; data: ProfileData } | null;
}
const labels: Record<string, string> = {
  filled: "已填",
  updated: "已更新",
  pending: "待处理",
  preserved: "已保留",
  verify: "待核验",
  stale: "已失效",
};
export function BrowserPanel({
  workspace,
  reload,
  notify,
  onDirty,
  profileSelection,
  onProfiles,
}: Props) {
  const state = workspace.state;
  const [status, setStatus] = useState<BrowserStatus | null>(null),
    [targets, setTargets] = useState<BrowserTarget[]>([]);
  const [channel, setChannel] = useState("msedge"),
    [targetId, setTargetId] = useState(""),
    [versionId, setVersionId] = useState(""),
    [versionSource, setVersionSource] = useState<"application" | "manual" | "run">("application"),
    [applicationId, setApplicationId] = useState("");
  const [overrides, setOverrides] = useState<Fields>({}),
    [busy, setBusy] = useState(false),
    [fields, setFields] = useState<BrowserField[]>([]);
  const [help, setHelp] = useState(false);
  const [startCollapsed, setStartCollapsed] = useState(false);
  const display = startCollapsed ? "悬浮球" : "悬浮窗";
  const [connecting, setConnecting] = useState(false),
    [connectionError, setConnectionError] = useState("");
  const [valueSource, setValueSource] = useState<"run" | "saved" | "editor">("run");
  const [fieldId, setFieldId] = useState(""),
    [answer, setAnswer] = useState(""),
    [draftId, setDraftId] = useState(""),
    [allowAi, setAllowAi] = useState(false);
  const [newApplication, setNewApplication] = useState<Extract<
    Editor,
    { kind: "create" }
  > | null>(null);
  const [confirm, setConfirm] = useState<null | {
    title: string;
    detail: string;
    actions: Record<string, () => Promise<void>>;
    cancelReview?: boolean;
    generation?: string;
  }>(null);
  const epoch = useRef(0);
  const profile = profileFor(state, versionId);
  const version = profile?.version;
  const selectionBase =
    valueSource === "editor" && profileSelection?.versionId === versionId
      ? profileSelection.data
      : version?.data;
  const draft = state.tasks.find((t) => t.id === draftId);
  const selectedField = fields.find((f) => f.id === fieldId);
  const live = status?.state;
  const run = status?.run;
  const active = profileFor(state, run?.profileVersionId ?? null);
  const sameApplication = (run?.applicationId ?? "") === applicationId;
  const currentValues = valueSource === "run" && sameApplication && run?.profileVersionId === versionId
    ? run.selection : selectionBase;
  const profileReady = !!run && sameApplication && run.id === live?.runId && run.profileVersionId === versionId &&
    live.profileVersionId === versionId && !live.needsProfileConfirmation;
  const selectedApplication = state.applications.find(
    (a) => a.id === applicationId,
  );
  const selectedJob = state.jobs.find(
    (job) => job.id === selectedApplication?.jobSnapshotId,
  );
  const call = <T,>(command: Record<string, unknown>) =>
    request<T>("browser", { datasetId: state.datasetId, command });
  const refresh = async () => {
    const value = await call<BrowserStatus>({ kind: "status" });
    setStatus(value);
    return value;
  };
  const perform = async (
    action: () => Promise<void>,
    onError?: (message: string) => void,
  ) => {
    if (busy) return;
    setBusy(true);
    try {
      await action();
      await refresh();
    } catch (error) {
      const { code, message } = errorOf(error);
      if (code === "STALE_TASK" && confirm?.generation) {
        setConfirm(null);
        await reload();
        await refresh();
      }
      if (onError) onError(message);
      else notify(message, true);
    } finally {
      setBusy(false);
    }
  };
  useEffect(() => {
    onDirty(
      !!answer.trim() || Object.keys(overrides).length > 0 || !!newApplication,
    );
  }, [answer, overrides, newApplication, onDirty]);
  useEffect(() => {
    epoch.current++;
    const current = epoch.current;
    let stopped = false;
    setStatus(null);
    setTargets([]);
    setTargetId("");
    setFields([]);
    setFieldId("");
    setDraftId("");
    setOverrides({});
    setAnswer("");
    setConnectionError("");
    const poll = async () => {
      try {
        const value = await call<BrowserStatus>({ kind: "status" });
        if (!stopped && current === epoch.current) setStatus(value);
      } catch {
        /* 操作时显示具体错误，后台轮询不覆盖当前编辑。 */
      }
    };
    void poll();
    const timer = setInterval(() => void poll(), 1500);
    window.addEventListener("focus", poll);
    return () => {
      stopped = true;
      clearInterval(timer);
      window.removeEventListener("focus", poll);
    };
  }, [state.datasetId]);
  const changeVersion = (id: string, source: typeof versionSource) => {
    setVersionId(id);
    setVersionSource(source);
    setOverrides({});
    setDraftId("");
    setAnswer("");
    setValueSource("run");
  };
  const controlProfile = (action: "review" | "cancel_review") =>
    call<BrowserState>({ kind: "control", action, runId: run?.id, profileVersionId: run?.profileVersionId });
  const canPause = !!run && live?.connected && live.status !== "stopped";
  const linkApplication = (id: string) => {
    setApplicationId(id);
    if (versionSource === "run") setVersionSource("application");
    if (canPause) void perform(async () => {
      await controlProfile((run.applicationId ?? "") === id ? "cancel_review" : "review");
    });
  };
  const boundId = selectedApplication?.profileVersionId;
  useEffect(() => {
    if (versionSource !== "application") return;
    const next = boundId || versionId || state.profiles[0]?.currentVersionId;
    if (next && next !== versionId) changeVersion(next, "application");
  }, [boundId, versionSource, versionId, state.profiles]);
  useEffect(() => {
    setAllowAi(false);
  }, [fieldId, versionId, live?.runId, live?.generation, profileReady]);
  useEffect(() => {
    if (!busy && confirm?.generation && confirm.generation !== live?.generation)
      setConfirm(null);
  }, [busy, confirm, live?.generation]);
  useEffect(() => {
    // 悬浮窗已完成的换档也要同步到客户端，不覆盖为其他申请准备的选择。
    if (run && run.id === live?.runId && run.profileVersionId === live.profileVersionId &&
        sameApplication && run.profileVersionId !== versionId) {
      changeVersion(run.profileVersionId, run.profileVersionId === boundId ? "application" : "manual");
      setFields([]);
    }
  }, [live?.profileVersionId]);
  const describe = (item: NonNullable<typeof profile>) => {
    const index = state.profiles.findIndex((p) => p.id === item.version.profileId);
    const owner = state.profiles[index];
    if (!state.profiles.some((p) => p.id !== owner.id && p.name === owner.name)) return item.name;
    const file = state.assets.find((a) => a.id === item.version.data.resumeAssetId);
    return `${item.name}（档案 ${index + 1} · ${file?.name || "未附简历"}）`;
  };
  const confirmProfile = async (prompt: (generation?: string) => NonNullable<typeof confirm>) => {
    if (!canPause) return setConfirm({ ...prompt(), generation: live?.generation });
    const paused = await controlProfile("review");
    setConfirm({ ...prompt(paused.generation), generation: paused.generation, cancelReview: sameApplication });
  };
  const cancelConfirmation = () => {
    setConfirm(null);
    if (confirm?.cancelReview) void perform(async () => { await controlProfile("cancel_review"); });
  };
  const applyProfile = (kind: "select" | "switch_profile" | "fill" | "blank" | "resume") => void perform(async () => {
    if (!profile || !selectionBase || !currentValues) return;
    const opening = kind === "select";
    const relink = !opening && !sameApplication;
    const filling = !opening && kind !== "switch_profile";
    const fill = async (id: string, runId: string | null) => {
      await call({
        ...(kind === "resume" ? { kind: "control", action: "resume" }
          : { kind: "fill", mode: kind === "blank" ? "blank" : "full" }),
        runId, profileVersionId: id,
      });
    };
    const bound = profileFor(state, boundId ?? null);
    const conflict = bound && bound.version.id !== versionId;
    // 看板改绑可能早于状态轮询。沿用与申请不同的版本前，核对上次选择是否仍有效。
    if (filling && profileReady && (!conflict || !(await refresh()).state.needsProfileConfirmation))
      return fill(versionId, run.id);
    const apply = async (chosen = profile.version, generation = live?.generation) => {
      // 只有原任务可沿用已应用的临时值。新编辑的值优先。
      const keep = !opening && !relink && chosen.id === run?.profileVersionId;
      const next = await call<BrowserState>({
        ...(opening || relink
          ? { kind: "select", targetId: opening ? targetId : live?.targetId, startCollapsed, applicationId: applicationId || null }
          : { kind: "switch_profile", runId: run?.id, generation }),
        profileVersionId: chosen.id,
        expectedBinding: boundId ?? null,
        selection: chosen.id === versionId
          ? materializeSelection(opening ? selectionBase : currentValues, overrides)
          : keep ? run.selection : chosen.data,
      });
      if (chosen.id !== versionId)
        changeVersion(chosen.id, chosen.id === boundId ? "application" : "run");
      setValueSource("run");
      setOverrides({});
      setDraftId("");
      setFields([]);
      if (opening || relink) setAnswer("");
      if (filling) await fill(chosen.id, next.runId);
    };
    if (!conflict && !filling && !relink) return apply();
    const other = conflict ? bound : active;
    if (!other || (!relink && other.version.id === versionId))
      return notify("档案切换尚未确认，请先核对当前任务。", true);
    const selectedLabel = bound && !conflict ? "申请档案" : "所选档案";
    const otherLabel = conflict ? "申请档案" : "当前任务档案";
    const jobName = (id?: string | null) => {
      const app = state.applications.find((a) => a.id === id);
      const job = state.jobs.find((j) => j.id === app?.jobSnapshotId)?.data;
      return job ? `${job.company} · ${job.title}` : "未关联";
    };
    const target = relink
      ? `当前任务「${jobName(run?.applicationId)}」，已选「${jobName(applicationId)}」。将为所选申请新建任务，原记录保留。`
      : "";
    const compare = other.version.id !== versionId;
    return confirmProfile((generation) => ({
      title: "选择本次填写档案",
      detail: target + (compare ? `${otherLabel}是「${describe(other)}」，` : "") +
        `${selectedLabel}是「${describe(profile)}」。本次填写和简历附件将使用同一份档案。${filling ? "选择后立即执行本次填写。" : ""}`,
      actions: {
        ...(compare && { [`使用${otherLabel}`]: () => apply(other.version, generation) }),
        [`使用${selectedLabel}`]: () => apply(profile.version, generation),
      },
    }));
  });
  const inspect = async () => {
    setFields(await call<BrowserField[]>({ kind: "inspect" }));
    setFieldId("");
    setDraftId("");
  };
  const choose = (title: string, detail: string, action: () => Promise<void>) =>
    setConfirm({ title, detail, actions: { 确认: action } });
  const advance = (saveDraft: boolean) => {
    if (!live || !profileReady) return;
    setConfirm({
      title: saveDraft ? "保存官网草稿" : "进入明确的下一步",
      detail: saveDraft ? "保存草稿可能将已填写资料发送给招聘网站。"
        : "只操作可识别的下一步按钮，可能向网站保存当前资料。最终提交和不明确动作仍由你处理。",
      generation: live.generation,
      actions: { 确认: async () => {
        await call({ kind: "advance", saveDraft, confirmed: true, runId: run.id,
          profileVersionId: versionId, documentId: live.documentId, generation: live.generation });
      } },
    });
  };
  const restore = (history: BrowserStatus["history"][number]) => {
    const application = state.applications.find((a) => a.id === history.applicationId);
    const bound = profileFor(state, application?.profileVersionId ?? null);
    const saved = profileFor(state, history.profileVersionId);
    const resume = async (fresh = false) => {
      const profileVersionId = fresh && bound ? bound.version.id : history.profileVersionId;
      await call({
        ...(fresh
          ? { kind: "select", applicationId: history.applicationId }
          : { kind: "resume_run", runId: history.id }),
        targetId, startCollapsed, profileVersionId, expectedBinding: application?.profileVersionId ?? null,
      });
      changeVersion(profileVersionId, fresh ? "application" : "run");
      setApplicationId(history.applicationId || "");
      setFields([]);
    };
    const title = "在所选页面恢复此任务";
    if (saved && bound && saved.version.id !== bound.version.id) {
      void perform(() => confirmProfile(() => ({
        title,
        detail: `申请档案是「${describe(bound)}」，历史任务使用「${describe(saved)}」。使用申请档案会新建任务，原记录保留。恢复历史任务不会恢复旧覆盖权。`,
        actions: { 使用申请档案: () => resume(true), 恢复历史任务: resume },
      })));
    } else {
      choose(title, "先在上方选择浏览器与本次申请页面。恢复固定档案和进度，但原有非空字段会重新核对，不恢复旧覆盖权。", resume);
    }
  };
  const saveAnswer = async () => {
    if (!version || !selectedField || !answer.trim()) return;
    const data = structuredClone(version.data);
    data.answers.push({ question: selectedField.label, answer: answer.trim() });
    await mutate(state, {
      kind: "save_profile",
      profileId: version.profileId,
      expectedVersionId: version.id,
      name:
        state.profiles.find((p) => p.id === version.profileId)?.name || "档案",
      data,
    });
    await reload();
    notify("已显式保存为该档案的新版本，当前填写仍使用原固定版本。");
  };
  const confirmSubmitted = async () => {
    let application = selectedApplication;
    if (!application) return;
    const usedVersion =
      status?.run?.applicationId === application.id
        ? status.run.profileVersionId
        : undefined;
    if (
      usedVersion &&
      application.profileVersionId !== usedVersion &&
      !application.confirmedSubmittedAt
    ) {
      const snapshot = state.jobs.find(
        (j) => j.id === application!.jobSnapshotId,
      );
      if (!snapshot)
        throw {
          code: "INPUT_INVALID",
          message: "岗位快照缺失，请先刷新核对。",
        };
      await mutate(state, {
        kind: "update_application",
        id: application.id,
        expectedRevision: application.revision,
        job: snapshot.data,
        profileVersionId: usedVersion,
        stage: application.stage,
        endReason: application.endReason,
        nextAction: application.nextAction,
        dueAt: application.dueAt,
        notes: application.notes,
      });
      const refreshed = await reload();
      application = refreshed.state.applications.find(
        (a) => a.id === application!.id,
      );
      if (!application)
        throw {
          code: "INPUT_INVALID",
          message: "申请记录已变化，请刷新核对。",
        };
    }
    await mutate(state, {
      kind: "confirm_submitted",
      id: application.id,
      expectedRevision: application.revision,
      confirmed: true,
      submittedAt: new Date().toISOString(),
    });
    await reload();
    notify("已记录你确认的实际提交；重复填写不会增加投递数。");
  };

  const connected = !!live?.connected;
  const resume = state.assets.find(
    (asset) => asset.id === version?.data.resumeAssetId,
  );
  const connect = () => {
    setConnecting(true);
    setConnectionError("");
    void perform(async () => {
      setTargetId("");
      setTargets([]);
      setTargets(await call<BrowserTarget[]>({ kind: "connect", channel }));
    }, setConnectionError).finally(() => setConnecting(false));
  };
  const refreshPages = () =>
    void perform(async () => {
      const pages = await call<BrowserTarget[]>({ kind: "targets" });
      setTargets(pages);
      if (!pages.some((p) => p.id === targetId)) setTargetId("");
    });
  return (
    <section
      className="workflow-panel browser-workspace"
      aria-label="浏览器与投递"
    >
      <div className="bridge-guide">
        <p>先在浏览器打开投递页，再选择要填写的标签页。</p>
        <button className="ghost" onClick={() => setHelp(true)}>
          <Icon name="info" size={16} />
          连接帮助
        </button>
      </div>
      <div className="bridge-grid">
        <section className="bridge-main">
          <header className="row">
            <h2>选择浏览器</h2>
            <span className="spacer" />
            <span
              className={
                connected ? "connection-light live" : "connection-light"
              }
            >
              <i />
              {connecting ? "连接中" : connected ? "已连接" : "未连接"}
            </span>
          </header>
          <BrowserChoices
            channel={channel}
            disabled={busy || connected}
            onChange={(v) => {
              setChannel(v);
              setConnectionError("");
            }}
          />
          {!connected && (
            <div className="connect-browser">
              <ConnectDrawing />
              <h3>连接已打开的浏览器</h3>
              <p>
                {connecting
                  ? `请到 ${channel === "msedge" ? "Edge" : "Chrome"} 核对连接请求并允许，本次最多等待 90 秒。`
                  : "连接后可选择投递页，无需安装浏览器扩展。"}
              </p>
              <button className="primary" disabled={busy} onClick={connect}>
                <Icon name="link" size={17} />
                {connecting ? "正在等待浏览器连接…" : "连接现有浏览器"}
              </button>
              {connectionError && (
                <p className="notice error" role="alert">
                  {connectionError}
                </p>
              )}
            </div>
          )}
          {connected && (
            <div className="page-chooser">
              <div className="row">
                <h3>选择投递页</h3>
                <span className="spacer" />
                <button
                  className="ghost"
                  disabled={busy}
                  onClick={() =>
                    void perform(async () => {
                      await call({ kind: "disconnect" });
                      setTargetId("");
                      setTargets([]);
                      setFields([]);
                      setFieldId("");
                    })
                  }
                >
                  断开连接
                </button>
              </div>
              {!!targets.length && (
                <div
                  className="target-list"
                  role="group"
                  aria-label="本次申请页面"
                >
                  {targets.map((target) => (
                    <button
                      key={target.id}
                      disabled={busy}
                      className="tab-option"
                      title={target.url}
                      aria-pressed={target.id === targetId}
                      onClick={() => setTargetId(target.id)}
                    >
                      <Icon name="web" size={21} />
                      <span className="col">
                        <strong>{target.title || target.url}</strong>
                        <small>{target.url}</small>
                      </span>
                      <i className="radio-indicator" />
                    </button>
                  ))}
                </div>
              )}
              {!targets.length && (
                <p className="muted small">
                  请在浏览器中打开投递页，再刷新页面列表。
                </p>
              )}
            </div>
          )}
          {connected && (
            <div className="row connection-actions">
              <button className="ghost" disabled={busy} onClick={refreshPages}>
                <Icon name="refresh" size={14} />
                刷新页面列表
              </button>
            </div>
          )}
        </section>
        <section className="bridge-side">
          <header className="row">
            <BrandMark size={23} />
            <h2>填写助手</h2>
          </header>
          {state.profiles.length ? (
            <>
              <Field label="填写档案">
                <select
                  value={versionId}
                  disabled={busy}
                  onChange={(e) => changeVersion(e.target.value, e.target.value ? "manual" : "application")}
                >
                  <option value="">请选择档案</option>
                  {state.profiles.map((p) => (
                    <optgroup key={p.id} label={p.name}>
                      {[...p.versions].reverse().map((v, i) => (
                        <option key={v.id} value={v.id}>
                          {p.name} · V{p.versions.length - i} ·{" "}
                          {formatDate(v.createdAt)}
                          {v.id === p.currentVersionId ? " · 当前版本" : ""}
                        </option>
                      ))}
                    </optgroup>
                  ))}
                </select>
              </Field>

              <div className="bridge-file">
                <Icon name="docs" size={15} />
                <span className="cut">
                  {resume
                    ? resume.name +
                      (resume.status === "available" ? "" : " · 副本不可用")
                    : "未附简历，可使用已保存的档案字段"}
                </span>
              </div>
            </>
          ) : (
            <div className="bridge-empty">
              <h3>先准备一份档案</h3>
              <p>保存后就能用已有资料填写，缺少的内容可以手动补充。</p>
              <button className="secondary" onClick={onProfiles}>
                前往个人档案
                <Icon name="arrow" size={15} />
              </button>
            </div>
          )}
          {profileSelection?.versionId === versionId && (
            <label className="check small">
              <input
                type="checkbox"
                checked={valueSource === "editor"}
                onChange={(e) => {
                  setValueSource(e.target.checked ? "editor" : "saved");
                  setOverrides({});
                }}
              />
              使用档案页已确认的仅本次值。配套附件仍使用该档案原版本简历，请核对内容一致性。
            </label>
          )}

          <h3>启动时显示</h3>
          <DisplayChoice
            disabled={busy}
            collapsed={startCollapsed}
            onChange={setStartCollapsed}
          />
          <p className="bridge-hint">
            <Icon name="window" size={16} />
            助手就绪后，主窗口自动最小化。
          </p>
          <button
            className="primary launch-assistant"
            disabled={
              busy ||
              !connected ||
              !version ||
              !targets.some((t) => t.id === targetId)
            }
            onClick={() => applyProfile("select")}
          >
            <Icon name="upRight" size={17} />
            在此页面打开{display}
          </button>
        </section>
      </div>
      <div className="bridge-end">
        <span>
          <Icon name="lock" size={15} />
          只处理你授权的投递页面。
        </span>
        <span>补充填写只填空白，最终提交由你完成。</span>
      </div>
      <div className="bridge-link">
        <Field label="关联申请（可选）">
          <select
            value={applicationId}
            disabled={busy}
            onChange={(e) => linkApplication(e.target.value)}
          >
            <option value="">暂不关联</option>
            {state.applications.map((a) => {
              const j = state.jobs.find((j) => j.id === a.jobSnapshotId);
              return (
                <option key={a.id} value={a.id}>
                  {j?.data.company} · {j?.data.title} · {j?.data.channel} ·{" "}
                  {j?.data.batch}
                </option>
              );
            })}
          </select>
        </Field>

        <button
          className="ghost"
          disabled={busy}
          onClick={() =>
            setNewApplication({
              kind: "create",
              stage: "pending",
              profileVersionId: versionId,
              url: targets.find((t) => t.id === targetId)?.url ?? "",
            })
          }
        >
          <Icon name="plus" size={15} />
          新建申请记录
        </button>

        {live?.runId && (
          <button
            className="secondary"
            disabled={busy || !version || !connected}
            onClick={() => applyProfile("switch_profile")}
          >
            换档／应用仅本次值
          </button>
        )}
      </div>
      {version && currentValues && (
        <details>
          <summary>仅本次填写的临时值（不修改档案）</summary>
          <div className="form-grid">
            {FIELD_GROUPS.flatMap((group) => {
              const value =
                currentValues[group.key] ?? (group.repeat ? [] : {});
              const entries = Array.isArray(value) ? value : [value];
              return entries.flatMap((entry, index) =>
                group.fields.map((field) => {
                  const path = group.repeat
                    ? `${group.key}.${index}.${field.key}`
                    : `${group.key}.${field.key}`;
                  const Control = field.multiline ? "textarea" : "input";
                  return (
                    <Field
                      key={path}
                      label={`${group.label}${group.repeat ? ` ${index + 1}` : ""} · ${field.label}`}
                    >
                      <Control
                        placeholder={field.placeholder}
                        value={overrides[path] ?? entry[field.key] ?? ""}
                        onChange={(e) =>
                          setOverrides({ ...overrides, [path]: e.target.value })
                        }
                      />
                    </Field>
                  );
                }),
              );
            })}
          </div>
          <button onClick={() => { setValueSource("saved"); setOverrides({}); }}>清除临时值</button>
        </details>
      )}

      <div role="status" className="bridge-status">
        <strong>
          {connecting ? "正在等待浏览器连接…" : live?.message || "尚未连接"}
        </strong>
        {live?.url && (
          <p>
            {live.url} · 当前任务使用「{active ? describe(active) : live.profileName}」 · 待处理 {live.pending}
          </p>
        )}
        {live?.runId && !sameApplication ? (
          <p>所选申请与当前任务不同。填写前请核对申请和档案，或选回原申请继续当前任务。</p>
        ) : live?.runId && !profileReady && (
          <p>请先核对当前任务和所选档案。换档后需重新核对字段并授权 AI 起草。</p>
        )}
      </div>
      {(connected ||
        live?.runId ||
        !!fields.length ||
        !!live?.results.length) && (
        <>
          <div className="actions">
            {[
              ["fill", "一键填写"],
              ["blank", "补充填写"],
              ["pause", "暂停"],
              ["resume", "继续"],
              ["stop", "停止"],
            ].map(([action, label]) => (
              <button
                key={action}
                disabled={busy || !live?.runId || !live.connected}
                onClick={() => action === "fill" || action === "blank" || action === "resume"
                  ? applyProfile(action)
                  : void perform(async () => { await call({ kind: "control", action }); })}
              >
                {label}
              </button>
            ))}
            <button
              disabled={busy || !live?.connected}
              onClick={() => void perform(inspect)}
            >
              核对字段／处理待办
            </button>
          </div>
          <div className="actions">
            <button
              disabled={busy || !profileReady || !live?.connected}
              onClick={() => advance(false)}
            >
              下一步
            </button>
            <button
              disabled={busy || !profileReady || !live?.connected}
              onClick={() => advance(true)}
            >
              保存明确草稿
            </button>
            <button
              disabled={
                busy ||
                !selectedApplication ||
                !selectedJob ||
                !!selectedApplication.confirmedSubmittedAt
              }
              onClick={() =>
                choose(
                  "确认已经实际提交",
                  `将“${selectedJob?.data.company} · ${selectedJob?.data.title}”记录为已投。仅在你已经本人完成网站最终提交后确认；此操作不会替你点击网站提交。`,
                  confirmSubmitted,
                )
              }
            >
              我已在网站完成提交
            </button>
          </div>
          {!!fields.length && (
            <section>
              <h3>字段与开放题</h3>
              <Field label="当前页面字段">
                <select
                  value={fieldId}
                  onChange={(e) => {
                    setFieldId(e.target.value);
                    setAnswer("");
                    setDraftId("");
                  }}
                >
                  <option value="">选择待处理字段</option>
                  {fields.map((f) => (
                    <option key={f.id} value={f.id}>
                      {f.section} · {f.label} {f.value ? "（已有内容）" : ""}
                    </option>
                  ))}
                </select>
              </Field>
              {selectedField && (
                <>
                  <p>
                    页面现值：{selectedField.value || "空白"}。
                    {selectedField.touched
                      ? "你已手动修改，此字段将保留。"
                      : ""}
                  </p>
                  {selectedField.type === "file" &&
                    !selectedField.resumeUpload && (
                      <p>未确认是简历上传入口，请在网站核对附件用途。</p>
                    )}
                  {selectedField.type === "file" &&
                    selectedField.resumeUpload && (
                      <button
                        disabled={
                          busy ||
                          !profileReady ||
                          selectedField.disabled ||
                          selectedField.touched
                        }
                        onClick={() =>
                          choose(
                            "替换已有附件",
                            "允许用刚核对的配套简历替换这个字段的附件吗？页面或档案变化后，需要重新核对。",
                            async () => {
                              await call({
                                kind: "upload",
                                fieldId,
                                fieldToken: selectedField.fieldToken,
                                confirmed: true,
                              });
                              await inspect();
                            },
                          )
                        }
                      >
                        确认替换配套附件
                      </button>
                    )}
                  {selectedField.requiresPersonalAction && <p>请本人在网站处理此项。</p>}
                  {selectedField.type !== "file" && !selectedField.requiresPersonalAction && (
                    <>
                      <label>
                        <input
                          type="checkbox"
                          disabled={!profileReady}
                          checked={profileReady && allowAi}
                          onChange={(e) => setAllowAi(e.target.checked)}
                        />
                        允许把当前字段与「{active && describe(active)}」（含已应用的临时值）发给聊天模型起草
                      </label>
                      <button
                        disabled={busy || !profileReady || !allowAi}
                        onClick={() =>
                          void perform(async () => {
                            const task = await call<ModelTask>({
                              kind: "draft",
                              runId: run?.id,
                              profileVersionId: versionId,
                              fieldId,
                              fieldToken: selectedField.fieldToken,
                            });
                            setAllowAi(false);
                            setDraftId(task.id);
                            await reload();
                          })
                        }
                      >
                        AI匹配／起草
                      </button>
                      {draft && (
                        <div>
                          <p>
                            模型：{draft.provider.name}／{draft.provider.model}{" "}
                            · {draft.status}
                          </p>
                          <pre className="text-preview">
                            {draft.content || "正在生成…"}
                          </pre>
                          {draft.error && (
                            <p role="alert">{draft.error.message}</p>
                          )}
                          <button
                            disabled={busy || !profileReady || draft.status !== "completed"}
                            onClick={() =>
                              choose(
                                "核对模型建议后写入",
                                "请确认建议没有虚构经历、日期、个人贡献或其他事实。写入仍遵守手改和原有值保护。",
                                async () => {
                                  await call({
                                    kind: "apply_draft",
                                    taskId: draft.id,
                                    confirmed: true,
                                  });
                                  setDraftId("");
                                  await inspect();
                                },
                              )
                            }
                          >
                            确认建议并写入
                          </button>
                          <button
                            disabled={busy || draft.status !== "running"}
                            onClick={() =>
                              void perform(async () => {
                                await request("cancel_task", {
                                  datasetId: state.datasetId,
                                  taskId: draft.id,
                                });
                                await reload();
                              })
                            }
                          >
                            停止生成
                          </button>
                          <button
                            disabled={!draft.content}
                            onClick={() => setAnswer(draft.content)}
                          >
                            复制到可编辑回答
                          </button>
                        </div>
                      )}
                      <Field label="核对后的回答">
                        <textarea
                          rows={5}
                          value={answer}
                          onChange={(e) => setAnswer(e.target.value)}
                        />
                      </Field>
                      {!!version?.data.answers.length && (
                        <Field label="复用已保存问答">
                          <select
                            defaultValue=""
                            onChange={(e) => {
                              const item =
                                version.data.answers[Number(e.target.value)];
                              if (item) setAnswer(item.answer || "");
                            }}
                          >
                            <option value="">选择后核对再写入</option>
                            {version.data.answers.map((item, i) => (
                              <option key={i} value={i}>
                                {item.question}
                              </option>
                            ))}
                          </select>
                        </Field>
                      )}
                      <button
                        disabled={busy || !profileReady || !answer.trim()}
                        onClick={() =>
                          choose(
                            "确认回答后写入",
                            "只写入所选字段，不自动保存到档案。已有非空和手改内容仍保留。",
                            async () => {
                              await call({
                                kind: "write_answer",
                                fieldId,
                                fieldToken: selectedField.fieldToken,
                                value: answer,
                                confirmed: true,
                              });
                              setAnswer("");
                              await inspect();
                            },
                          )
                        }
                      >
                        确认回答并写入
                      </button>
                      <button
                        disabled={busy || !answer.trim() || !version}
                        onClick={() =>
                          choose(
                            "保存问答到指定档案",
                            "将当前字段问题和回答显式保存为所选档案的新版本，其它档案不变。",
                            saveAnswer,
                          )
                        }
                      >
                        主动保存问答到档案
                      </button>
                    </>
                  )}
                </>
              )}
            </section>
          )}
          <h3>本次结果</h3>
          <p>
            已填表示回读页面成功；服务端保存与正式投递需另行确认。红标和待处理项应人工核对。
          </p>
          {live?.results.length ? (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>字段</th>
                    <th>结果</th>
                    <th>页面值</th>
                    <th>说明</th>
                  </tr>
                </thead>
                <tbody>
                  {live.results.map((item, i) => (
                    <tr key={`${item.documentId}:${item.fieldId}:${i}`}>
                      <td>{item.label}</td>
                      <td>{labels[item.status] || item.status}</td>
                      <td>{item.actual}</td>
                      <td>{item.reason}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p>尚无填写结果。</p>
          )}
        </>
      )}
      {help && (
        <Dialog
          title="连接帮助"
          onCancel={() => setHelp(false)}
          actions={
            <button className="primary" onClick={() => setHelp(false)}>
              知道了
            </button>
          }
        >
          <ol>
            <li>
              在所选 {channel === "msedge" ? "Edge" : "Chrome"} 的地址栏打开{" "}
              <code>
                {channel === "msedge"
                  ? "edge://inspect/#remote-debugging"
                  : "chrome://inspect/#remote-debugging"}
              </code>
              。
            </li>
            <li>
              如果页面提供现有会话的远程调试选项，请本人开启。出现连接请求时，核对后允许
              Super-Offer 连接。
            </li>
            <li>
              点击“连接现有浏览器”，选中已打开的简历表单，再点击“在此页面打开
              {display}”。
            </li>
          </ol>
          <p className="muted">
            若浏览器没有该选项，当前版本尚不能走此授权路径。应用不会自动修改安全设置，也不会强制换成专用浏览器实例。
          </p>

          <p>
            悬浮球可拖动，点击后展开。用「一键填写」写入可识别字段，用「补充填写」只补空白。点击「返回客户端」可以核对详细结果。
          </p>
        </Dialog>
      )}
      <details>
        <summary>历史填写记录（重连不恢复字段覆盖权）</summary>
        {status?.history.map((run) => (
          <article key={run.id}>
            <strong>
              {formatDate(run.createdAt)} · {run.state.profileName}
            </strong>
            <p>
              {run.state.url} · {run.state.message} · {run.state.results.length}
              项
            </p>
            <button
              disabled={busy || !targetId}
              onClick={() => restore(run)}
            >
              在所选页面恢复
            </button>
            <details>
              <summary>查看结果</summary>
              {run.state.results.map((r, i) => (
                <p key={i}>
                  {r.label}：{r.actual} — {r.reason}
                </p>
              ))}
            </details>
          </article>
        ))}
      </details>
      {confirm && (
        <Dialog
          title={confirm.title}
          busy={busy}
          onCancel={cancelConfirmation}
          actions={
            <>
              <button disabled={busy} onClick={cancelConfirmation}>
                取消
              </button>
              {Object.entries(confirm.actions).map(([label, action]) => (
                <button
                  key={label}
                  disabled={busy}
                  onClick={() =>
                    void perform(async () => {
                      await action();
                      setConfirm(null);
                    })
                  }
                >
                  {label}
                </button>
              ))}
            </>
          }
        >
          <p>{confirm.detail}</p>
        </Dialog>
      )}
      {newApplication && (
        <ApplicationEditor
          state={state}
          editor={newApplication}
          close={() => setNewApplication(null)}
          saved={async (id, message) => {
            await reload();
            linkApplication(id);
            setNewApplication(null);
            notify(message);
          }}
        />
      )}
    </section>
  );
}
