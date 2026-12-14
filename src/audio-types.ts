import { request } from "./api";
import type { BusinessLink } from "./s4-types";

export interface AudioPart {
  id: string;
  startFrame: number;
  frames: number;
  status: string;
  taskId: string | null;
  body: string;
  error: string | null;
}
export interface AudioJob {
  id: string;
  kind: "file" | "voice" | "manual";
  assetId: string | null;
  title: string;
  link: BusinessLink;
  revision: number;
  status: string;
  media: { extension: string; sampleRate: number; channels: number; frames: number; incomplete: string | null } | null;
  parts: AudioPart[];
  waveform?: number[];
  currentTranscriptVersionId: string | null;
  coverageNote: string;
  hasTemporaryFile: boolean;
  inserted: boolean;
  insertedPartIds?: string[];
  error: string | null;
}
export interface Segment {
  id: string;
  speaker: string;
  source: "transcription" | "user_recollection" | "recruiter_feedback";
  text: string;
}
export interface Transcript {
  id: string;
  parentId: string | null;
  createdAt: string;
  corrected: boolean;
  segments: Segment[];
  coverageNote: string;
  link: BusinessLink;
  parts: AudioPart[];
}
export interface AudioReport {
  id: string;
  transcriptVersionId: string;
  taskId: string;
  createdAt: string;
  corrected: boolean;
  points: { kind: "ai_inference" | "recruiter_feedback" | "practice"; segmentId: string; quote: string; text: string }[];
}
export interface AudioView { job: AudioJob; current: Transcript | null; versions: { id: string }[]; reviews: AudioReport[] }
export interface DraftCursor { text: string; start: number; end: number; edit: number }
export interface VoicePreview { jobId: string; partIds: string[]; text: string }
export function sameCursor(a: DraftCursor, b: DraftCursor) {
  return a.text === b.text && a.start === b.start && a.end === b.end && a.edit === b.edit;
}
export const audio = <T,>(datasetId: string, command: Record<string, unknown>) =>
  request<T>("audio", { datasetId, command });
export const retryable = (part: AudioPart) => ["pending", "failed", "interrupted", "cancelled"].includes(part.status);
export const stateLabel = (s: string) => ({
  ready: "可转写", pending: "待转写", running: "转写中", reviewing: "生成复盘中",
  recording: "采集中", completed: "已完成", partial: "部分完成", interrupted: "已中断",
  cancelled: "已停止", failed: "失败", silent: "全零静音", sent: "回答已发送", cleanup_pending: "回答已发送，录音待清理", discarded: "已丢弃",
}[s] ?? s);
export const sourceLabels = { transcription: "转写记录", user_recollection: "用户回忆", recruiter_feedback: "招聘方明确反馈（用户标注）" };
export const manualSegment = (): Segment => ({ id: crypto.randomUUID(), speaker: "未知", source: "user_recollection", text: "" });
export function partRange(p: AudioPart, rate: number) {
  return `${(p.startFrame / rate).toFixed(2)}–${((p.startFrame + p.frames) / rate).toFixed(2)} 秒`;
}
