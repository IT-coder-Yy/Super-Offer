import { useCallback, useEffect, useRef, useState } from "react";
import { errorOf, request } from "./api";
import { audio, manualSegment, partRange, retryable, sourceLabels, stateLabel } from "./audio-types";
import type { AudioJob, AudioView, Segment, Transcript } from "./audio-types";
import type { S3PanelProps, SessionSummary } from "./s3-types";
import type { BusinessLink } from "./s4-types";
import "./audio.css";

function SegmentEditor({ segments, change }: { segments: Segment[]; change: (next: Segment[]) => void }) {
  function edit(id: string, patch: Partial<Segment>) { change(segments.map(s => s.id === id ? { ...s, ...patch } : s)); }
  return <>{segments.map((s, i) => <fieldset className="audio-segment" key={s.id}>
    <legend>第 {i + 1} 段</legend>
    <label>说话人<input aria-label="说话人" value={s.speaker} onChange={e => edit(s.id, { speaker: e.target.value })} /></label>
    <label>来源<select aria-label="来源" value={s.source} onChange={e => edit(s.id, { source: e.target.value as Segment["source"] })}>
      {Object.entries(sourceLabels).map(([v, label]) => <option key={v} value={v}>{label}</option>)}
    </select></label>
    <label className="audio-paragraph">文字<textarea aria-label="文字" rows={5} value={s.text} onChange={e => edit(s.id, { text: e.target.value })} /></label>
    <button type="button" onClick={() => change(segments.filter(x => x.id !== s.id))}>移除此段</button>
  </fieldset>)}<button type="button" onClick={() => change([...segments, manualSegment()])}>补充一段</button></>;
}

function Evidence({ version }: { version: Transcript }) {
  return <div><p>{version.corrected ? "已校对" : "未经校对"} · {new Date(version.createdAt).toLocaleString()} · {version.coverageNote}</p>
    {version.parts.filter(p => p.status !== "completed").map(p => <p key={p.id}>区段 {p.id} · {stateLabel(p.status)} {p.error}</p>)}
    {version.segments.map(s => <blockquote key={s.id}><small>{s.speaker} · {sourceLabels[s.source]} · {s.id}</small><p>{s.text}</p></blockquote>)}</div>;
}

export function AudioReviewPanel({ workspace, reload, notify, onDirty }: S3PanelProps) {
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
  const [link, setLink] = useState<BusinessLink>({});
  const [busy, setBusy] = useState(false);
  const showing = useRef(selected);
  showing.current = selected;
  const editing = segments !== null || newManual;
  const job = view?.job;
  const current = view?.versions.find(v => v.id === job?.currentTranscriptVersionId);
  const active = job?.status === "running" || job?.status === "reviewing";
  const asr = state.providers.find(p => p.purpose === "asr");
  const chat = state.providers.find(p => p.purpose === "chat");
  const refresh = useCallback(async () => {
    const all = await audio<AudioJob[]>(dataset, { kind: "list" });
    setJobs(all);
  }, [dataset]);
  useEffect(() => {
    void refresh().catch(e => notify(errorOf(e).message, true));
    void request<SessionSummary[]>("interview", { datasetId: dataset, command: { kind: "list" } }).then(setSessions).catch(e => notify(errorOf(e).message, true));
  }, [dataset, refresh, notify]);
  useEffect(() => {
    if (!selected) { setView(null); return; }
    let disposed = false;
    const load = () => audio<AudioView>(dataset, { kind: "view", jobId: selected });
    void load().then(v => { if (!disposed) { setView(v); setLink(v.job.link); } }).catch(e => { if (!disposed) notify(errorOf(e).message, true); });
    return () => { disposed = true; };
  }, [selected, dataset, notify]);
  useEffect(() => {
    if (!active || !selected) return;
    let disposed = false;
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      try {
        const v = await audio<AudioView>(dataset, { kind: "view", jobId: selected });
        if (disposed) return;
        setView(v);
        if (["running", "reviewing"].includes(v.job.status)) timer = setTimeout(poll, 650);
        else { await refresh(); await reload(); }
      } catch (e) { if (!disposed) notify(errorOf(e).message, true); }
    }
    timer = setTimeout(poll, 300);
    return () => { disposed = true; clearTimeout(timer); };
  }, [active, selected, dataset, refresh, reload, notify]);
  useEffect(() => { onDirty(editing); return () => onDirty(false); }, [editing, onDirty]);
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
        setView(latest);
        if (latest.job.currentTranscriptVersionId !== fields.parentId) throw error;
        v = await audio<AudioView>(dataset, { ...payload, expectedRevision: latest.job.revision });
      }
      if (showing.current === job.id) { setView(v); setLink(v.job.link); resetEditor(); }
      await refresh();
    });
  }
  const association = <fieldset className="audio-association"><legend>关联记录</legend>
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
      <button disabled={busy || editing} onClick={() => void run(async () => {
        const j = await request<AudioJob | null>("audio_select", { datasetId: dataset });
        if (j) { await refresh(); select(j.id); await reload(); }
      })}>导入音频</button>
      <button disabled={busy || editing} onClick={() => { select(""); setView(null); setNewManual(true); setSegments([manualSegment()]); setLink({}); }}>新建手工记录</button>
      <label>稿件<select aria-label="稿件" value={selected} disabled={editing || busy} onChange={e => { setView(null); select(e.target.value); }}>
        <option value="">选择稿件</option>{jobs.map(j => <option key={j.id} value={j.id}>{j.title} · {stateLabel(j.status)}</option>)}</select></label>
    </div>
    {newManual && <><label>记录名称<input aria-label="记录名称" value={title} onChange={e => setTitle(e.target.value)} /></label>{association}</>}
    {job && <><h3>{job.title}</h3><p>{stateLabel(job.status)} {job.error}</p>
      {job.media && <p>{job.media.extension.toUpperCase()} · {job.media.sampleRate} Hz · {job.media.channels} 声道 · {(job.media.frames / job.media.sampleRate).toFixed(2)} 秒 · {job.media.incomplete}</p>}
      <p>{job.coverageNote}</p>
      <details><summary>业务关联</summary>{association}<button disabled={busy || editing || active} onClick={() => command("link", { link })}>保存关联</button></details>
      {job.parts.length > 0 && <><p>转写目的地：{asr ? asr.name + " · " + asr.endpoint + " · " + asr.model : "请先在设置中配置 ASR"}</p>
        <button disabled={busy || editing || active || !asr || !job.parts.some(retryable)} onClick={() => command("start", { partIds: job.parts.filter(retryable).map(p => p.id), providerVersion: asr?.version })}>发送待转写区段</button>
        <ol>{job.parts.map(p => <li key={p.id}>{partRange(p, job.media!.sampleRate)} · {stateLabel(p.status)} {p.error}
          {p.body && <details><summary>服务返回的文字</summary><p>{p.body}</p></details>}
          {retryable(p) && <button disabled={busy || active || editing || !asr} onClick={() => command("start", { partIds: [p.id], providerVersion: asr?.version })}>仅转写此段</button>}</li>)}</ol></>}
      {active && <button onClick={() => void run(async () => { await audio(dataset, { kind: "stop", jobId: job.id }); setView(await audio(dataset, { kind: "view", jobId: job.id })); await refresh(); })}>停止任务</button>}
      {!editing && <><h3>当前稿本</h3>{current && <Evidence version={current} />}
        <button disabled={busy || job.status === "running"} onClick={() => { setBase({ revision: job.revision, parent: job.currentTranscriptVersionId }); setSegments(current?.segments.map(s => ({ ...s })) ?? [manualSegment()]); }}>校正文字与说话人</button>
        <p>复盘目的地：{chat ? chat.name + " · " + chat.endpoint + " · " + chat.model : "请先配置聊天服务"}。只发送本版稿段、来源和覆盖情况。</p>
        <button disabled={busy || active || !chat || !current?.segments.some(s => s.text.trim())} onClick={() => command("review", { transcriptVersionId: current?.id, providerVersion: chat?.version })}>用当前稿本生成复盘</button></>}
      {view?.reviews.slice().reverse().map(r => { const v = view.versions.find(t => t.id === r.transcriptVersionId); return <article key={r.id}>
        <h3>面试复盘 · {new Date(r.createdAt).toLocaleString()}</h3><p>AI 分析 · {r.corrected ? "依据已校对稿" : "依据未校对初稿"}</p>
        {r.points.map((p, i) => { const s = v?.segments.find(s => s.id === p.segmentId); return <div key={i}>
          <strong>{{ai_inference: "AI 推断", practice: "复练建议", recruiter_feedback: "招聘方明确反馈（用户标注）"}[p.kind]}</strong>
          <p>{p.text}</p><details><summary>查看引文“{p.quote}”</summary><small>{p.segmentId} · {s?.speaker}</small><blockquote>{s?.text}</blockquote></details>
        </div>; })}
        <details><summary>本报告引用的稿本及原文</summary><small>{r.transcriptVersionId}</small>{v && <Evidence version={v} />}</details></article>; })}
    </>}
    {segments && <><SegmentEditor segments={segments} change={setSegments} /><div className="actions">
      <button disabled={busy || (newManual && !title.trim()) || !segments.some(s => s.text.trim())} onClick={() => newManual ? void run(async () => {
        const v = await audio<AudioView>(dataset, { kind: "manual", title, link, segments, operationId: crypto.randomUUID() });
        resetEditor(); await refresh(); select(v.job.id);
      }) : command("correct", { parentId: base?.parent, expectedRevision: base?.revision, segments })}>保存为新版本</button>
      <button disabled={busy} onClick={resetEditor}>取消编辑</button></div></>}
  </section>;
}
