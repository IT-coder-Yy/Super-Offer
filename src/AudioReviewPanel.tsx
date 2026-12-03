import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { errorOf, request } from "./api";
import { audio, manualSegment, partRange, retryable, sourceLabels, stateLabel } from "./audio-types";
import type { AudioJob, AudioView, Segment, Transcript } from "./audio-types";
import type { S3PanelProps, SessionSummary } from "./s3-types";
import type { BusinessLink } from "./s4-types";
import "./audio.css";

function SegmentEditor({ segments, change, disabled }: { segments: Segment[]; change: (next: Segment[]) => void; disabled: boolean }) {
  function edit(id: string, patch: Partial<Segment>) { change(segments.map(s => s.id === id ? { ...s, ...patch } : s)); }
  return <>{segments.map((s, i) => <fieldset className="audio-segment" key={s.id} disabled={disabled}>
    <legend>第 {i + 1} 段</legend>
    <label>说话人<input aria-label="说话人" value={s.speaker} onChange={e => edit(s.id, { speaker: e.target.value })} /></label>
    <label>来源<select aria-label="来源" value={s.source} onChange={e => edit(s.id, { source: e.target.value as Segment["source"] })}>
      {Object.entries(sourceLabels).map(([v, label]) => <option key={v} value={v}>{label}</option>)}
    </select></label>
    <label className="audio-paragraph">文字<textarea aria-label="文字" rows={5} value={s.text} onChange={e => edit(s.id, { text: e.target.value })} /></label>
    <button type="button" onClick={() => change(segments.filter(x => x.id !== s.id))}>移除此段</button>
  </fieldset>)}<button type="button" disabled={disabled} onClick={() => change([...segments, manualSegment()])}>补充一段</button></>;
}

function Evidence({ version }: { version: Transcript }) {
  return <div><p>{version.corrected ? "已校对" : "未经校对"} · {new Date(version.createdAt).toLocaleString()} · {version.coverageNote}</p>
    {version.parts.filter(p => p.status !== "completed").map(p => <p key={p.id}>区段 {p.id} · {stateLabel(p.status)} {p.error}</p>)}
    {version.segments.map(s => <blockquote key={s.id}><small>{s.speaker} · {sourceLabels[s.source]} · {s.id}</small><p>{s.text}</p></blockquote>)}</div>;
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
  const segment = version.segments.find(s => s.id === segmentId);
  return segment ? <><small>{segment.id} · {segment.speaker}</small><blockquote>{segment.text}</blockquote></> : <p>该版本没有对应稿段。</p>;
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
  const association = <fieldset className="audio-association" disabled={busy || (!newManual && (editing || active))}><legend>关联记录</legend>
    <label>申请<select aria-label="申请" value={link.applicationId ?? ""} onChange={e => setLink({ applicationId: e.target.value || null })}>
      <option value="">未关联</option>{state.applications.map(a => { const j = state.jobs.find(j => j.id === a.jobSnapshotId);
        return <option key={a.id} value={a.id}>{j ? j.data.company + " · " + j.data.title : a.id}</option>; })}</select></label>
    <label>真实面试轮次<select aria-label="真实面试轮次" value={link.interviewId ?? ""} onChange={e => setLink({ ...link, interviewId: e.target.value || null })}>
      <option value="">未关联</option>{state.interviews.filter(i => i.applicationId === link.applicationId).map(i => <option key={i.id} value={i.id}>{i.title}</option>)}</select></label>
    <label>练习或模拟场次<select aria-label="练习或模拟场次" value={link.sessionId ?? ""} onChange={e => setLink({ ...link, sessionId: e.target.value || null })}>
      <option value="">未关联</option>{sessions.filter(s => !link.applicationId || s.applicationId === link.applicationId).map(s => <option key={s.id} value={s.id}>{s.role} · {s.stage} · {new Date(s.createdAt).toLocaleString()}</option>)}</select></label>
  </fieldset>;
  return <section className="workflow-panel audio-review" aria-label="音频与复盘"><h2>音频与复盘</h2>
    <p>支持 MP3 Layer III、PCM16 WAV、单音轨 AAC-LC M4A。单／双声道，16、44.1 或 48 kHz，每份至多 50 MiB、2 小时。仅在开始转写后向所选 ASR 发送音频。</p>
    <div className="actions">
      <button disabled={busy || unsaved} onClick={() => void run(async () => {
        const j = await request<AudioJob | null>("audio_select", { datasetId: dataset });
        if (j) { await refresh(); choose(j.id); await reload(); }
      })}>导入音频</button>
      <button disabled={busy || unsaved} onClick={() => { choose(""); setNewManual(true); setSegments([manualSegment()]); }}>新建手工记录</button>
      <label>稿件<select aria-label="稿件" value={selected} disabled={unsaved || busy} onChange={e => choose(e.target.value)}>
        <option value="">选择稿件</option>{jobs.map(j => <option key={j.id} value={j.id}>{j.title} · {stateLabel(j.status)}</option>)}</select></label>
    </div>
    {viewError && <p role="alert">{viewError} <button onClick={() => retryView(n => n + 1)}>重新读取稿件</button></p>}
    {newManual && <><label>记录名称<input aria-label="记录名称" disabled={busy} value={title} onChange={e => setTitle(e.target.value)} /></label>{association}</>}
    {job && <><h3>{job.title}</h3><p>{stateLabel(job.status)} {job.error}</p>
      {job.media && <p>{job.media.extension.toUpperCase()} · {job.media.sampleRate} Hz · {job.media.channels} 声道 · {(job.media.frames / job.media.sampleRate).toFixed(2)} 秒 · {job.media.incomplete}</p>}
      <p>{job.coverageNote}</p>
      <details><summary>业务关联{linkDirty && " · 未保存"}</summary>{association}<button disabled={busy || editing || active || !linkDirty} onClick={() => command("link", { link })}>保存关联</button>
        {linkDirty && <button disabled={busy} onClick={() => setLink(null)}>放弃关联修改</button>}</details>
      {job.parts.length > 0 && <><p>转写目的地：{asr ? asr.name + " · " + asr.endpoint + " · " + asr.model : "请先在设置中配置 ASR"}</p>
        <button disabled={busy || unsaved || active || !asr || !job.parts.some(retryable)} onClick={() => command("start", { partIds: job.parts.filter(retryable).map(p => p.id), providerVersion: asr?.version })}>发送待转写区段</button>
        <ol>{job.parts.map(p => <li key={p.id}>{partRange(p, job.media!.sampleRate)} · {stateLabel(p.status)} {p.error}
          {p.body && <details><summary>服务返回的文字</summary><p>{p.body}</p></details>}
          {retryable(p) && <button disabled={busy || active || unsaved || !asr} onClick={() => command("start", { partIds: [p.id], providerVersion: asr?.version })}>仅转写此段</button>}</li>)}</ol></>}
      {active && <button disabled={busy} onClick={() => void run(async () => { await audio(dataset, { kind: "stop", jobId: job.id }); accept(await audio(dataset, { kind: "view", jobId: job.id })); await refresh(); })}>停止任务</button>}
      {!editing && <><h3>当前稿本</h3>{current && <Evidence version={current} />}
        <button disabled={busy || linkDirty || job.status === "running"} onClick={() => { setBase({ revision: job.revision, parent: job.currentTranscriptVersionId }); setSegments(current?.segments.map(s => ({ ...s })) ?? [manualSegment()]); }}>校正文字与说话人</button>
        {!!view && view.versions.length > 1 && <div><label>历史稿本<select aria-label="历史稿本" value={historicalId} onChange={e => setHistoricalId(e.target.value)}>
          <option value="">选择查看版本</option>{view.versions.map((v,i) => v.id !== current?.id && <option key={v.id} value={v.id}>第 {i + 1} 版 · {v.id.slice(-8)}</option>)}</select></label>
          {historicalId && <VersionEvidence key={historicalId} id={historicalId} current={current} read={readVersion} />}</div>}
        <p>复盘目的地：{chat ? chat.name + " · " + chat.endpoint + " · " + chat.model : "请先配置聊天服务"}。只发送本版稿段、来源和覆盖情况。</p>
        <button disabled={busy || active || linkDirty || !chat || !current?.segments.some(s => s.text.trim())} onClick={() => command("review", { transcriptVersionId: current?.id, providerVersion: chat?.version })}>用当前稿本生成复盘</button></>}
      {view?.reviews.slice().reverse().map(r => <article key={r.id}>
        <h3>面试复盘 · {new Date(r.createdAt).toLocaleString()}</h3><p>AI 分析 · {r.corrected ? "依据已校对稿" : "依据未校对初稿"}</p>
        {r.points.map((p, i) => <div key={i}>
          <strong>{{ai_inference: "AI 推断", practice: "复练建议", recruiter_feedback: "招聘方明确反馈（用户标注）"}[p.kind]}</strong>
          <p>{p.text}</p><Disclosure label={`查看引文“${p.quote}”`}><VersionEvidence id={r.transcriptVersionId} current={current} read={readVersion} segmentId={p.segmentId}/></Disclosure>
        </div>)}
        <Disclosure label="本报告引用的稿本及原文"><small>{r.transcriptVersionId}</small><VersionEvidence id={r.transcriptVersionId} current={current} read={readVersion}/></Disclosure></article>)}
    </>}
    {segments && <><SegmentEditor segments={segments} change={setSegments} disabled={busy}/><div className="actions">
      <button disabled={busy || (newManual && !title.trim()) || !segments.some(s => s.text.trim())} onClick={() => newManual ? void run(async () => {
        const v = await audio<AudioView>(dataset, { kind: "manual", title, link, segments, operationId: crypto.randomUUID() });
        resetEditor(); choose(v.job.id); await refresh();
      }) : command("correct", { parentId: base?.parent, expectedRevision: base?.revision, segments })}>保存为新版本</button>
      <button disabled={busy} onClick={resetEditor}>取消编辑</button></div></>}
  </section>;
}
