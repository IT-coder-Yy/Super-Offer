import { useCallback, useEffect, useRef, useState } from "react";
import { errorOf } from "./api";
import { audio, retryable, sameCursor, stateLabel } from "./audio-types";
import type { AudioJob, AudioView, DraftCursor, VoicePreview } from "./audio-types";
import type { Provider } from "./types";
import workletUrl from "./voice-worklet.js?url&no-inline";
import "./audio.css";

interface Props {
  datasetId: string;
  sessionId: string;
  turnId: string;
  readDraft: () => DraftCursor;
  onTranscript: (preview: VoicePreview, cursor: DraftCursor, current: () => boolean) => Promise<void>;
  onDiscarded: (jobId: string) => void;
  notify: (message: string, error?: boolean) => void;
}
interface Recording {
  id: string;
  stream?: MediaStream;
  context?: AudioContext;
  node?: AudioWorkletNode;
  writes: Promise<void>;
  failure?: unknown;
  sequence: number;
  queued: number;
  sealed?: Promise<AudioJob | null>;
  discarded?: boolean;
  drained?: () => void;
}
function close(r: Recording) {
  r.stream?.getTracks().forEach(track => { track.onended = null; track.stop(); });
  r.node?.disconnect();
  if (r.context && r.context.state !== "closed") void r.context.close().catch(() => {});
}
function seal(datasetId: string, r: Recording): Promise<AudioJob | null> {
  // 切页和“结束并转写”共用一次封存，先收 Worklet 尾帧，再等已入队的写入。
  return r.sealed ??= Promise.resolve().then(async () => {
    try {
      if (!r.discarded && r.node && r.context && r.context.state !== "closed") {
        await new Promise<void>(resolve => {
          const timer = setTimeout(() => { r.failure ??= new Error("设备中断，尾部采样未能确认。"); resolve(); }, 700);
          r.drained = () => { clearTimeout(timer); resolve(); };
          try { r.node!.port.postMessage("finish"); }
          catch (e) { r.failure ??= e; r.drained(); }
        });
      }
    } finally { close(r); }
    await r.writes;
    return r.discarded ? null : audio<AudioJob>(datasetId, { kind: "seal_voice", jobId: r.id });
  });
}
function message(e: unknown) {
  if (e instanceof DOMException) {
    if (e.name === "NotAllowedError") return "麦克风权限已拒绝，可在系统设置中调整后重试。";
    if (e.name === "NotFoundError") return "未找到可用的麦克风。";
    return "麦克风不可用或设备已断开。";
  }
  return e instanceof Error ? e.message : errorOf(e).message;
}
function pendingText(job: AudioJob) {
  return job.parts.some(p => p.body.trim() && !(job.insertedPartIds?.includes(p.id) ?? job.inserted));
}
export function VoiceInput({ datasetId, sessionId, turnId, readDraft, onTranscript, onDiscarded, notify }: Props) {
  const [jobs, setJobs] = useState<AudioJob[]>([]);
  const [provider, setProvider] = useState<Provider | null>();
  const [stage, setStage] = useState<"idle" | "permission" | "recording" | "saving">("idle");
  const [captureError, setCaptureError] = useState("");
  const recording = useRef<Recording | null>(null);
  const failedSeal = useRef<string | null>(null);
  const mounted = useRef(false);
  const generation = useRef(0);
  const pendingDraft = useRef(new Map<string, DraftCursor | null>());
  const requested = useRef(new Set<string>());
  const inserting = useRef(new Set<string>());
  const discarded = useRef(new Set<string>());
  const callbacks = useRef({ onTranscript, notify, readDraft });
  callbacks.current = { onTranscript, notify, readDraft };
  const list = useCallback(async () => {
    const g = generation.current;
    const data = await audio<{ jobs: AudioJob[]; provider: Provider | null }>(datasetId, { kind: "voice_list", sessionId, turnId });
    if (mounted.current && g === generation.current) { setJobs(data.jobs); setProvider(data.provider); }
    return data.jobs;
  }, [datasetId, sessionId, turnId]);
  const attach = useCallback(async (id: string, cursor = callbacks.current.readDraft()) => {
    if (inserting.current.has(id)) return;
    inserting.current.add(id);
    const g = generation.current;
    try {
      const v = await audio<{ text: string; partIds: string[] }>(datasetId, { kind: "attach_voice", jobId: id });
      const current = () => mounted.current && g === generation.current && !discarded.current.has(id);
      if (!current() || !sameCursor(cursor, callbacks.current.readDraft())) return;
      pendingDraft.current.delete(id);
      await callbacks.current.onTranscript({ ...v, jobId: id }, cursor, current);
      await list();
    } finally { inserting.current.delete(id); }
  }, [datasetId, list]);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      generation.current++;
      const r = recording.current;
      if (r) void seal(datasetId, r).catch(() => {});
      recording.current = null;
      pendingDraft.current.clear();
      for (const id of requested.current) void audio(datasetId, { kind: "stop", jobId: id }).catch(() => {});
      requested.current.clear();
    };
  }, [datasetId]);
  const needsRefresh = useCallback((j: AudioJob) => j.status === "running" || (j.status === "recording" && j.id !== recording.current?.id), []);
  const running = jobs.some(needsRefresh);
  const firstRead = provider === undefined;
  useEffect(() => {
    if (!firstRead && !running) return;
    let disposed = false;
    let readFailed = false;
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      try {
        const next = await list();
        if (disposed) return;
        readFailed = false;
        for (const j of next) {
          if (!pendingDraft.current.has(j.id) || j.status === "running" || j.status === "recording") continue;
          requested.current.delete(j.id);
          const original = pendingDraft.current.get(j.id);
          pendingDraft.current.delete(j.id);
          if (j.status === "completed" && pendingText(j) && original && sameCursor(original, callbacks.current.readDraft())) await attach(j.id, original);
        }
        if (next.some(needsRefresh)) timer = setTimeout(poll, 400);
      } catch (e) {
        if (!disposed) {
          if (!readFailed) callbacks.current.notify(message(e), true);
          readFailed = true;
          timer = setTimeout(poll, 650);
        }
      }
    }
    if (firstRead) void poll();
    else timer = setTimeout(poll, 200);
    return () => { disposed = true; clearTimeout(timer); };
  }, [firstRead, running, list, attach, needsRefresh]);
  async function transcribe(j: AudioJob, g = generation.current) {
    if (!mounted.current || g !== generation.current || discarded.current.has(j.id)) return;
    if (!provider) throw new Error("请先在设置中配置语音转写服务。");
    const parts = j.parts.filter(retryable);
    if (!parts.length) { await list(); callbacks.current.notify("本次录音没有可转写的区段。", true); return; }
    if (!pendingDraft.current.has(j.id)) pendingDraft.current.set(j.id, j.inserted ? null : callbacks.current.readDraft());
    requested.current.add(j.id);
    const v = await audio<AudioView>(datasetId, { kind: "start", jobId: j.id, expectedRevision: j.revision,
      operationId: crypto.randomUUID(), providerVersion: provider.version, partIds: parts.map(p => p.id) });
    if (!mounted.current || g !== generation.current || discarded.current.has(j.id)) { await audio(datasetId, { kind: "stop", jobId: j.id }); return; }
    setCaptureError("");
    setJobs(all => [...all.filter(item => item.id !== j.id), v.job]);
  }
  async function finish(r: Recording, send: boolean) {
    if (recording.current !== r || r.sealed) return;
    const g = generation.current;
    setStage("saving");
    try {
      const j = await seal(datasetId, r);
      if (!j || recording.current !== r || !mounted.current) return;
      await list();
      if (g !== generation.current || recording.current !== r) return;
      if (r.failure) { setCaptureError(message(r.failure)); return; }
      if (send) await transcribe(j, g);
    } catch (e) {
      if (mounted.current && g === generation.current) {
        failedSeal.current = r.id;
        callbacks.current.notify(message(e), true);
        setProvider(undefined);
      }
    } finally {
      if (recording.current === r) recording.current = null;
      if (mounted.current && g === generation.current && !recording.current) setStage("idle");
    }
  }
  async function begin() {
    if (stage !== "idle" || recording.current) return;
    const g = ++generation.current;
    const cursor = callbacks.current.readDraft();
    setCaptureError("");
    setStage("permission");
    let r: Recording | null = null;
    try {
      if (!navigator.mediaDevices?.getUserMedia || !window.AudioContext) throw new Error("当前窗口无法访问麦克风。");
      const j = await audio<AudioJob>(datasetId, { kind: "begin_voice", sessionId, turnId });
      r = { id: j.id, writes: Promise.resolve(), sequence: 0, queued: 0 };
      const current = r;
      if (!mounted.current || g !== generation.current) { await audio(datasetId, { kind: "cancel_voice", jobId: j.id }); return; }
      recording.current = r;
      pendingDraft.current.set(j.id, cursor);
      r.stream = await navigator.mediaDevices.getUserMedia({ video: false, audio: { channelCount: { ideal: 1 } } });
      if (recording.current !== r) { close(r); return; }
      r.context = new AudioContext();
      if (![16000, 44100, 48000].includes(r.context.sampleRate)) throw new Error("当前麦克风采样率不受支持，请选择 16、44.1 或 48 kHz。");
      await r.context.audioWorklet.addModule(workletUrl);
      if (recording.current !== r) { close(r); return; }
      r.node = new AudioWorkletNode(r.context, "super-offer-voice-pcm", { numberOfOutputs: 1, outputChannelCount: [1] });
      const mute = r.context.createGain(); mute.gain.value = 0;
      r.context.createMediaStreamSource(r.stream).connect(r.node).connect(mute).connect(r.context.destination);
      let writeFailed = false;
      let overflow = false;
      r.node.port.onmessage = event => {
        if (event.data === "finished") { current.drained?.(); return; }
        if (current.discarded || writeFailed || overflow || !(event.data instanceof Int16Array)) return;
        if (current.queued >= 32) { overflow = true; current.failure = new Error("本地采样写入跟不上设备，已收部分可重试。"); void finish(current, false); return; }
        const sequence = current.sequence++;
        const samples = Array.from(event.data as Int16Array);
        current.queued++;
        current.writes = current.writes.then(async () => {
          if (current.discarded || writeFailed) return;
          await audio(datasetId, { kind: "voice_chunk", jobId: j.id, sequence, sampleRate: current.context!.sampleRate, samples });
        }).catch(e => { writeFailed = true; current.failure ??= e; void finish(current, false); }).finally(() => { current.queued--; });
      };
      r.stream.getAudioTracks().forEach(track => { track.onended = () => {
        current.failure = new Error("麦克风已断开；已收音频保留，可手动转写。"); void finish(current, false);
      }; });
      await r.context.resume();
      if (recording.current === r) setStage("recording");
    } catch (e) {
      if (r) {
        if (recording.current === r) recording.current = null;
        if (!r.discarded) await seal(datasetId, r).catch(() => {});
      }
      if (mounted.current && generation.current === g) { setStage("idle"); setCaptureError(message(e)); }
    }
  }
  async function discard(id?: string) {
    const r = recording.current;
    if (!id || r?.id === id) {
      generation.current++;
      if (r) { recording.current = null; r.discarded = true; r.drained?.(); close(r); id = r.id; }
      setStage("idle");
    }
    if (id) {
      discarded.current.add(id);
      pendingDraft.current.delete(id);
      requested.current.delete(id);
      await audio(datasetId, { kind: "cancel_voice", jobId: id });
      setCaptureError("");
      onDiscarded(id);
    }
    await list();
  }
  const act = (f: Promise<unknown>) => { void f.catch(e => { if (mounted.current) callbacks.current.notify(message(e), true); }); };
  return <fieldset className="audio-voice"><legend>语音输入</legend>
    {captureError && <p className="notice error" role="status">{captureError}</p>}
    <p>{firstRead ? "正在读取本题录音和转写配置…" : provider ? "转写目的地：" + provider.name + " · " + provider.endpoint + " · " + provider.model : "请先在设置中配置 ASR。"} 仅录麦克风，单次最多 5 分钟。</p>
    <div className="actions">{stage === "idle" && <button type="button" disabled={!provider || running} onClick={() => act(begin())}>录制回答</button>}
    {stage === "permission" && <p>等待麦克风授权…</p>}
    {stage === "recording" && <button type="button" onClick={() => { if (recording.current) act(finish(recording.current, true)); }}>结束并转写</button>}
    {stage !== "idle" && <button type="button" onClick={() => act(discard())}>取消录音</button>}</div>
    {(stage !== "idle" || jobs.some(j => pendingText(j) || (j.hasTemporaryFile && (!j.inserted || j.parts.some(retryable))))) &&
      <p>发送或结束本题前，请先转写并插入要保留的内容，或丢弃本次录音。</p>}
    {jobs.filter(j => j.status !== "recording" || j.id === failedSeal.current).map(j => <div key={j.id}>
      <small>{j.status === "recording" ? "尚未封存" : stateLabel(j.status)} {j.error} {j.parts.filter(p => p.error).map(p => p.error).join(" ")}</small>
      {j.status === "running" && <button type="button" onClick={() => {
        pendingDraft.current.delete(j.id); act(audio(datasetId, { kind: "stop", jobId: j.id }).then(list));
      }}>停止转写</button>}
      {j.status !== "running" && j.parts.some(p => p.body.trim()) && <><p>{j.parts.map(p => p.body).filter(Boolean).join("\n")}</p>
        {pendingText(j) ? <button type="button" onClick={() => act(attach(j.id))}>{j.inserted ? "补入新转写区段" : "插入当前草稿"}</button> :
          <small>已插入草稿，确认发送回答后清理录音。</small>}</>}
      {(j.status === "interrupted" || j.status === "recording") && !j.media && <button type="button" onClick={() => act(audio(datasetId, { kind: "seal_voice", jobId: j.id }).then(list))}>重新封存录音</button>}
      {j.status !== "running" && j.hasTemporaryFile && j.parts.some(retryable) && <button type="button" onClick={() => act(transcribe(j))}>转写剩余区段</button>}
      {(j.hasTemporaryFile || pendingText(j) || j.status === "interrupted" || j.status === "recording") && <button type="button" onClick={() => act(discard(j.id))}>{j.hasTemporaryFile ? "删除本次录音" : "丢弃本次语音输入"}</button>}
    </div>)}
  </fieldset>;
}
