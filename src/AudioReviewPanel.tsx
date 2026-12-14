import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { errorOf, request } from "./api";
import { audio, manualSegment, retryable, sourceLabels, stateLabel } from "./audio-types";
import type { AudioJob, AudioView, Segment, Transcript } from "./audio-types";
import type { S3PanelProps, SessionSummary } from "./s3-types";
import type { BusinessLink } from "./s4-types";
import { Icon } from "./Icons";
import { AudioTimeline } from "./AudioTimeline";
import "./audio.css";

const jobLabel = (job: AudioJob) =>
  job.kind === "manual" && job.status === "ready" ? "手工记录" : stateLabel(job.status);

function SegmentEditor({
  segments,
  change,
  disabled,
  children,
}: {
  segments: Segment[];
  change: (next: Segment[]) => void;
  disabled: boolean;
  children: React.ReactNode;
}) {
  const [cursor, setCursor] = useState({ id: "", at: 0 });
  const [selected, select] = useState(0);
  const i = Math.max(0, Math.min(selected, segments.length - 1));
  const s = segments[i];
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const panel = list.current;
    const item = panel?.querySelector<HTMLElement>("[aria-pressed=true]");
    if (!panel || !item) return;
    if (item.offsetTop < panel.scrollTop) panel.scrollTop = item.offsetTop;
    else if (item.offsetTop + item.offsetHeight > panel.scrollTop + panel.clientHeight)
      panel.scrollTop = item.offsetTop + item.offsetHeight - panel.clientHeight;
  }, [i]);
  function edit(id: string, patch: Partial<Segment>) {
    change(segments.map((item) => (item.id === id ? { ...item, ...patch } : item)));
  }
  function switchTo(index: number) {
    setCursor({ id: "", at: 0 });
    select(index);
  }
  return (
    <div className="transcript-columns">
      <div className="paper-card">
        <div className="section-title">
          <h3>逐段校对</h3>
          <button
            className="secondary"
            type="button"
            disabled={disabled}
            onClick={() => {
              change([...segments, manualSegment()]);
              switchTo(segments.length);
            }}
          >
            <Icon name="plus" size={15} />
            补充一段
          </button>
        </div>
        <div className="segment-list" ref={list}>
          {segments.map((item, n) => (
            <button
              type="button"
              key={item.id}
              disabled={disabled}
              aria-pressed={n === i}
              onClick={() => switchTo(n)}
            >
              <small>
                第 {n + 1} 段<b>{item.speaker || "未知"}</b>
              </small>
              <span>{item.text || "待补充文字"}</span>
            </button>
          ))}
          {!s && <p className="muted">点击「补充一段」添加新的记录。</p>}
        </div>
      </div>
      <div className="paper-card">
        <datalist id="speakers">
          <option value="面试官" />
          <option value="候选人" />
        </datalist>
        {s && (
          <fieldset className="audio-segment" key={s.id} disabled={disabled}>
            <legend>校对片段 · 第 {i + 1} 段</legend>
            <label>
              说话人
              <input
                aria-label="说话人"
                list="speakers"
                value={s.speaker}
                onChange={(e) => edit(s.id, { speaker: e.target.value })}
              />
            </label>
            <label>
              来源
              <select
                aria-label="来源"
                value={s.source}
                onChange={(e) => edit(s.id, { source: e.target.value as Segment["source"] })}
              >
                {Object.entries(sourceLabels).map(([v, label]) => (
                  <option key={v} value={v}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
            <label className="audio-paragraph">
              文字
              <textarea
                aria-label="文字"
                rows={6}
                placeholder="输入这一段的原话或回忆…"
                value={s.text}
                onChange={(e) => edit(s.id, { text: e.target.value })}
                onSelect={(e) => {
                  const { selectionStart, selectionEnd } = e.currentTarget;
                  setCursor({ id: s.id, at: selectionStart === selectionEnd ? selectionStart : 0 });
                }}
              />
            </label>
            <div className="actions">
              <button
                type="button"
                disabled={
                  cursor.id !== s.id || !s.text.slice(0, cursor.at).trim() || !s.text.slice(cursor.at).trim()
                }
                onClick={() => {
                  const next = segments.slice();
                  next.splice(
                    i,
                    1,
                    { ...s, text: s.text.slice(0, cursor.at) },
                    { ...manualSegment(), source: s.source, text: s.text.slice(cursor.at) },
                  );
                  change(next);
                  switchTo(i + 1);
                }}
              >
                在光标处拆段
              </button>
              <button
                type="button"
                onClick={() => {
                  change(segments.filter((x) => x.id !== s.id));
                  switchTo(i);
                }}
              >
                移除此段
              </button>
            </div>
          </fieldset>
        )}
        {children}
        <p className="editor-tip">
          请核对技术名词、数字和否定词。多人说话混在一起时，可把光标放在换人处再拆段。
        </p>
      </div>
    </div>
  );
}

function Evidence({ version }: { version: Transcript }) {
  return (
    <div>
      <p>
        {version.corrected ? "已校对" : "未经校对"} · {new Date(version.createdAt).toLocaleString()} ·{" "}
        {version.coverageNote}
      </p>
      {version.parts.map(
        (p, i) =>
          p.status !== "completed" && (
            <p key={p.id} title={p.id}>
              第 {i + 1} 区段 · {stateLabel(p.status)} {p.error}
            </p>
          ),
      )}
      {version.segments.map((s, i) => (
        <blockquote key={s.id}>
          <small title={s.id}>
            第 {i + 1} 段 · {s.speaker} · {sourceLabels[s.source]}
          </small>
          <p>{s.text}</p>
        </blockquote>
      ))}
    </div>
  );
}

type ReadVersion = (id: string) => Promise<Transcript>;
function VersionEvidence({ id, current, read, segmentId }: {id: string; current: Transcript | null; read: ReadVersion; segmentId?: string}) {
  const [saved, setSaved] = useState<Transcript | null>(null);
  const [error, setError] = useState("");
  const [attempt, retry] = useState(0);
  const atCurrent = current?.id === id;
  useEffect(() => {
    if (atCurrent) return;
    let live = true;
    setSaved(null); setError("");
    read(id).then(v => { if (live) setSaved(v); }).catch(e => { if (live) setError(errorOf(e).message); });
    return () => { live = false; };
  }, [read, id, atCurrent, attempt]);
  const version = atCurrent ? current : saved?.id === id ? saved : null;
  if (!version) return error ? <p role="alert">{error} <button onClick={() => retry(n => n + 1)}>重读该稿本</button></p> : <p>正在读取稿本…</p>;
  if (!segmentId) return <Evidence version={version} />;
  const index = version.segments.findIndex(s => s.id === segmentId);
  const segment = version.segments[index];
  return segment ? <><small title={segment.id}>第 {index + 1} 段 · {segment.speaker}</small><blockquote>{segment.text}</blockquote></> : <p>该版本没有对应稿段。</p>;
}
function Disclosure({ label, children }: {label: string; children: React.ReactNode}) {
  const [expanded, setExpanded] = useState(false);
  return <details onToggle={e => setExpanded(e.currentTarget.open)}><summary>{label}</summary>{expanded && children}</details>;
}

export function AudioReviewPanel({ workspace, reload, notify, onDirty, visible = true }: S3PanelProps & {visible?: boolean}) {
  const { state } = workspace;
  const dataset = state.datasetId;
  const [jobs, setJobs] = useState<AudioJob[]>([]);
  const [sessions, setSessions] = useState<SessionSummary[]>([]);
  const [selected, select] = useState("");
  const [view, setView] = useState<AudioView | null>(null);
  const [segments, setSegments] = useState<Segment[] | null>(null);
  const [base, setBase] = useState<{ revision: number; parent: string | null } | null>(null);
  const [newManual, setNewManual] = useState(false);
  const [title, setTitle] = useState("");
  const [linkDraft, setLink] = useState<BusinessLink | null>(null);
  const [historicalId, setHistoricalId] = useState("");
  const [viewError, setViewError] = useState("");
  const [viewAttempt, retryView] = useState(0);
  const [busy, setBusy] = useState(false);
  const showing = useRef(selected);
  showing.current = selected;
  const accept = useCallback((next: AudioView) => {
    if (showing.current === next.job.id) setView(previous =>
      previous?.job.id === next.job.id && previous.job.revision > next.job.revision ? previous : next);
  }, []);
  const editing = segments !== null || newManual;
  const job = view?.job.id === selected ? view.job : null;
  const current = view?.current ?? null;
  const link = linkDraft ?? job?.link ?? {};
  const linkDirty = !!job && !!linkDraft && (["applicationId","interviewId","sessionId"] as const)
    .some(key => (linkDraft[key] ?? null) !== (job.link[key] ?? null));
  const unsaved = editing || linkDirty;
  const active = job?.status === "running" || job?.status === "reviewing";
  const asr = state.providers.find(p => p.purpose === "asr");
  const chat = state.providers.find(p => p.purpose === "chat");
  const readVersion = useMemo<ReadVersion>(() => {
    const reads = new Map<string, Promise<Transcript>>();
    return id => {
      const previous = reads.get(id);
      if (previous) return previous;
      const result = audio<Transcript>(dataset, {kind:"version", jobId:selected, versionId:id}).catch(e => {
        reads.delete(id); throw e;
      });
      reads.set(id, result);
      return result;
    };
  }, [dataset, selected]);
  const refresh = useCallback(async () => {
    const all = await audio<AudioJob[]>(dataset, { kind: "list" });
    setJobs(all);
  }, [dataset]);
  useEffect(() => {
    if (!visible) return;
    let live = true;
    audio<AudioJob[]>(dataset, {kind:"list"}).then(items => { if (live) setJobs(items); }).catch(e => { if (live) notify(errorOf(e).message, true); });
    request<SessionSummary[]>("interview", { datasetId: dataset, command: { kind: "list" } }).then(items => { if (live) setSessions(items); }).catch(e => { if (live) notify(errorOf(e).message, true); });
    return () => { live = false; };
  }, [dataset, visible, notify]);
  useEffect(() => {
    if (!visible || !selected) return;
    let disposed = false;
    const load = () => audio<AudioView>(dataset, { kind: "view", jobId: selected });
    void load().then(v => { if (!disposed) { accept(v); setViewError(""); } }).catch(e => { if (!disposed) setViewError(errorOf(e).message); });
    return () => { disposed = true; };
  }, [selected, dataset, visible, viewAttempt, accept]);
  useEffect(() => {
    if (!visible || !active || !selected) return;
    let disposed = false;
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      try {
        const v = await audio<AudioView>(dataset, { kind: "view", jobId: selected });
        if (disposed) return;
        accept(v);
        setViewError("");
        if (["running", "reviewing"].includes(v.job.status)) timer = setTimeout(poll, 650);
        else { await refresh(); await reload(); }
      } catch (e) {
        if (!disposed) { setViewError(errorOf(e).message); timer = setTimeout(poll, 1000); }
      }
    }
    timer = setTimeout(poll, 300);
    return () => { disposed = true; clearTimeout(timer); };
  }, [visible, active, selected, dataset, refresh, reload, accept]);
  useEffect(() => { onDirty(unsaved); return () => onDirty(false); }, [unsaved, onDirty]);
  function choose(id: string) { setView(null); setViewError(""); setHistoricalId(""); setLink(null); select(id); }
  function resetEditor() { setSegments(null); setBase(null); setNewManual(false); setTitle(""); }
  async function run(action: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    try { await action(); } catch (e) { notify(errorOf(e).message, true); } finally { setBusy(false); }
  }
  function command(kind: string, fields: Record<string, unknown> = {}) {
    if (!job) return;
    void run(async () => {
      const payload = { kind, jobId: job.id, expectedRevision: job.revision, operationId: crypto.randomUUID(), ...fields };
      let v: AudioView;
      try { v = await audio<AudioView>(dataset, payload); }
      catch (error) {
        if (kind !== "correct" || errorOf(error).code !== "VERSION_CONFLICT") throw error;
        const latest = await audio<AudioView>(dataset, { kind: "view", jobId: job.id });
        if (showing.current !== job.id) return;
        accept(latest);
        if (latest.job.currentTranscriptVersionId !== fields.parentId) throw error;
        v = await audio<AudioView>(dataset, { ...payload, expectedRevision: latest.job.revision });
      }
      if (showing.current === job.id) { accept(v); setViewError(""); setLink(null); resetEditor(); }
      await refresh();
    });
  }
  const association = (
    <fieldset className="audio-association" disabled={busy || (!newManual && (editing || active))}>
      <legend>关联记录</legend>
      <label>
        申请
        <select
          aria-label="申请"
          value={link.applicationId ?? ""}
          onChange={(e) => setLink({ applicationId: e.target.value || null })}
        >
          <option value="">未关联</option>
          {state.applications.map((a) => {
            const j = state.jobs.find((j) => j.id === a.jobSnapshotId);
            return (
              <option key={a.id} value={a.id}>
                {j ? j.data.company + " · " + j.data.title : a.id}
              </option>
            );
          })}
        </select>
      </label>
      <label>
        真实面试轮次
        <select
          aria-label="真实面试轮次"
          value={link.interviewId ?? ""}
          onChange={(e) => setLink({ ...link, interviewId: e.target.value || null })}
        >
          <option value="">未关联</option>
          {state.interviews
            .filter((i) => i.applicationId === link.applicationId)
            .map((i) => (
              <option key={i.id} value={i.id}>
                {i.title}
              </option>
            ))}
        </select>
      </label>
      <label>
        练习或模拟场次
        <select
          aria-label="练习或模拟场次"
          value={link.sessionId ?? ""}
          onChange={(e) => setLink({ ...link, sessionId: e.target.value || null })}
        >
          <option value="">未关联</option>
          {sessions
            .filter((s) => !link.applicationId || s.applicationId === link.applicationId)
            .map((s) => (
              <option key={s.id} value={s.id}>
                {s.role} · {s.stage} · {new Date(s.createdAt).toLocaleString()}
              </option>
            ))}
        </select>
      </label>
    </fieldset>
  );
  const blank = !selected && !newManual;
  const createButtons = (
    <div className="actions">
      <button
        className="primary"
        disabled={busy || unsaved}
        onClick={() =>
          void run(async () => {
            const j = await request<AudioJob | null>("audio_select", { datasetId: dataset });
            if (j) {
              await refresh();
              choose(j.id);
              await reload();
            }
          })
        }
      >
        <Icon name="wave" size={16} />
        导入音频
      </button>
      <button
        className="secondary"
        disabled={busy || unsaved}
        onClick={() => {
          choose("");
          setNewManual(true);
          setSegments([manualSegment()]);
        }}
      >
        <Icon name="pen" size={15} />
        新建手工记录
      </button>
    </div>
  );
  const blocked = busy || unsaved || active || !asr;
  return (
    <section className="workflow-panel audio-review" aria-label="音频与复盘">
      <div className="page-tools">
        <label>
          稿件
          <select
            aria-label="稿件"
            value={selected}
            disabled={unsaved || busy}
            onChange={(e) => choose(e.target.value)}
          >
            <option value="">选择稿件</option>
            {jobs.map((j) => (
              <option key={j.id} value={j.id}>
                {j.title} · {jobLabel(j)}
              </option>
            ))}
          </select>
        </label>
        {!blank && createButtons}
      </div>
      {blank && (
        <div className="paper-card paper-empty">
          <div className="empty-badge">
            <Icon name="wave" size={36} />
          </div>
          <h2>整理一场面试</h2>
          <p className="muted">
            支持 MP3 Layer III、PCM16 WAV、单音轨 AAC-LC M4A。单／双声道，16、44.1 或 48 kHz，每份至多 50
            MiB、2 小时。
          </p>
          {createButtons}
          <small>
            <Icon name="shield" size={15} />
            仅在开始转写后向所选 ASR 发送音频
          </small>
        </div>
      )}
      {viewError && (
        <p role="alert">
          {viewError} <button onClick={() => retryView((n) => n + 1)}>重新读取稿件</button>
        </p>
      )}
      {newManual && (
        <div className="paper-card manual-meta">
          <label>
            记录名称
            <input
              aria-label="记录名称"
              disabled={busy}
              value={title}
              placeholder="例如 技术二面回忆"
              onChange={(e) => setTitle(e.target.value)}
            />
          </label>
          {association}
        </div>
      )}
      {job && (
        <>
          <div className="paper-card audio-record">
            <div className="section-title">
              <h2>{job.title}</h2>
              <small>{jobLabel(job)}</small>
            </div>
            {job.error && <p className="notice error">{job.error}</p>}
            <AudioTimeline
              key={job.id}
              job={job}
              disabled={blocked}
              send={(id) => command("start", { partIds: [id], providerVersion: asr?.version })}
            />
            {job.parts.length > 0 && (
              <div className="track-send">
                <p>
                  转写目的地　
                  {asr ? asr.name + " · " + asr.endpoint + " · " + asr.model : "请先在 AI 服务中配置 ASR"}
                </p>
                <button
                  className="primary"
                  disabled={blocked || !job.parts.some(retryable)}
                  onClick={() =>
                    command("start", {
                      partIds: job.parts.filter(retryable).map((p) => p.id),
                      providerVersion: asr?.version,
                    })
                  }
                >
                  发送待转写区段
                </button>
              </div>
            )}
            <p className="muted">{job.coverageNote}</p>
            <details>
              <summary>业务关联{linkDirty && " · 未保存"}</summary>
              {association}
              <button
                disabled={busy || editing || active || !linkDirty}
                onClick={() => command("link", { link })}
              >
                保存关联
              </button>
              {linkDirty && (
                <button disabled={busy} onClick={() => setLink(null)}>
                  放弃关联修改
                </button>
              )}
            </details>
            {active && (
              <button
                disabled={busy}
                onClick={() =>
                  void run(async () => {
                    await audio(dataset, { kind: "stop", jobId: job.id });
                    accept(await audio(dataset, { kind: "view", jobId: job.id }));
                    await refresh();
                  })
                }
              >
                停止任务
              </button>
            )}
          </div>
          {!editing && (
            <div className="transcript-columns">
              <div className="paper-card current-version">
                <h3>当前稿本</h3>
                {current ? (
                  <Evidence version={current} />
                ) : (
                  <p className="muted">暂无转写文字，可先转写音频或手工补充。</p>
                )}
                <button
                  disabled={busy || linkDirty || job.status === "running"}
                  onClick={() => {
                    setBase({ revision: job.revision, parent: job.currentTranscriptVersionId });
                    setSegments(current?.segments.map((s) => ({ ...s })) ?? [manualSegment()]);
                  }}
                >
                  校正文字与说话人
                </button>
                {!!view && view.versions.length > 1 && (
                  <div>
                    <label>
                      历史稿本
                      <select
                        aria-label="历史稿本"
                        value={historicalId}
                        onChange={(e) => setHistoricalId(e.target.value)}
                      >
                        <option value="">选择查看版本</option>
                        {view.versions.map(
                          (v, i) =>
                            v.id !== current?.id && (
                              <option key={v.id} value={v.id}>
                                第 {i + 1} 版 · {v.id.slice(-8)}
                              </option>
                            ),
                        )}
                      </select>
                    </label>
                    {historicalId && (
                      <VersionEvidence
                        key={historicalId}
                        id={historicalId}
                        current={current}
                        read={readVersion}
                      />
                    )}
                  </div>
                )}
              </div>
              <div className="paper-card review-intro">
                <h3>面试复盘</h3>
                {current && !current.corrected && (
                  <p className="notice">初稿可能听错术语或混淆说话人。可以先校正，也可以直接按初稿复盘。</p>
                )}
                <p>
                  复盘目的地：
                  {chat ? chat.name + " · " + chat.endpoint + " · " + chat.model : "请先配置聊天服务"}
                  。只发送本版稿段、来源和覆盖情况。
                </p>
                <button
                  className="primary"
                  disabled={
                    busy || active || linkDirty || !chat || !current?.segments.some((s) => s.text.trim())
                  }
                  onClick={() =>
                    command("review", { transcriptVersionId: current?.id, providerVersion: chat?.version })
                  }
                >
                  用当前稿本生成复盘
                </button>
              </div>
            </div>
          )}
        </>
      )}
      {segments && (
        <SegmentEditor segments={segments} change={setSegments} disabled={busy}>
          <div className="actions edit-actions">
            <button
              className="primary"
              disabled={busy || (newManual && !title.trim()) || !segments.some((s) => s.text.trim())}
              onClick={() =>
                newManual
                  ? void run(async () => {
                      const v = await audio<AudioView>(dataset, {
                        kind: "manual",
                        title,
                        link,
                        segments,
                        operationId: crypto.randomUUID(),
                      });
                      resetEditor();
                      choose(v.job.id);
                      await refresh();
                    })
                  : command("correct", { parentId: base?.parent, expectedRevision: base?.revision, segments })
              }
            >
              保存为新版本
            </button>
            <button disabled={busy} onClick={resetEditor}>
              取消编辑
            </button>
          </div>
        </SegmentEditor>
      )}
      {view?.reviews
        .slice()
        .reverse()
        .map((r) => (
          <article className="paper-card" key={r.id}>
            <h3>面试复盘 · {new Date(r.createdAt).toLocaleString()}</h3>
            <p>AI 分析 · {r.corrected ? "依据已校对稿" : "依据未校对初稿"}</p>
            {r.points.map((p, i) => (
              <div key={i}>
                <strong>
                  {
                    {
                      ai_inference: "AI 推断",
                      practice: "复练建议",
                      recruiter_feedback: "招聘方明确反馈（用户标注）",
                    }[p.kind]
                  }
                </strong>
                <p>{p.text}</p>
                <Disclosure label={`查看引文“${p.quote}”`}>
                  <VersionEvidence
                    id={r.transcriptVersionId}
                    current={current}
                    read={readVersion}
                    segmentId={p.segmentId}
                  />
                </Disclosure>
              </div>
            ))}
            <Disclosure label="本报告引用的稿本及原文">
              <small>{r.transcriptVersionId}</small>
              <VersionEvidence id={r.transcriptVersionId} current={current} read={readVersion} />
            </Disclosure>
          </article>
        ))}
    </section>
  );
}
