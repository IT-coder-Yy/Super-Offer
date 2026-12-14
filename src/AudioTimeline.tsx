import { useState } from "react";
import { Icon, IconButton } from "./Icons";
import { partRange, retryable, stateLabel, type AudioJob } from "./audio-types";

function duration(seconds: number) {
  return [Math.floor(seconds / 60), Math.floor(seconds % 60)]
    .map((n) => String(n).padStart(2, "0"))
    .join(":");
}

export function AudioTimeline({
  job,
  disabled,
  send,
}: {
  job: AudioJob;
  disabled: boolean;
  send: (id: string) => void;
}) {
  const [chosen, setChosen] = useState(0);
  const { parts, media, waveform } = job;
  if (!media || !parts.length) return null;
  const i = Math.min(chosen, parts.length - 1);
  const part = parts[i];
  const from = part.startFrame / media.frames;
  const to = (part.startFrame + part.frames) / media.frames;

  return (
    <div className="audio-timeline">
      <div className="track-info">
        <Icon name="wave" size={17} />
        <span>
          {media.extension.toUpperCase()} · {media.sampleRate} Hz · {media.channels} 声道
        </span>
        <span className="spacer" />
        <b>{duration(media.frames / media.sampleRate)}</b>
        <span>共 {parts.length} 个转写区段</span>
      </div>
      {media.incomplete && <p className="notice">{media.incomplete}</p>}
      <div className="track-grid" role="group" aria-label="按时间选择转写区段">
        {waveform?.length ? (
          <svg
            viewBox={`0 0 ${waveform.length * 5} 96`}
            preserveAspectRatio="none"
            role="img"
            aria-label="本地音频相对音量"
          >
            {waveform.map((value, n) => {
              const center = (n + 0.5) / waveform.length;
              const height = 2 + (value / 255) * 88;
              return (
                <rect
                  key={n}
                  width="3"
                  x={n * 5 + 1}
                  y={(96 - height) / 2}
                  height={height}
                  rx="1.5"
                  fill={center >= from && center < to ? "var(--accent)" : "var(--line-strong)"}
                />
              );
            })}
          </svg>
        ) : null}
        <div className={waveform?.length ? "track-parts" : "track-parts simple-track"}>
          {parts.map((p, n) => (
            <button
              type="button"
              key={p.id}
              aria-pressed={i === n}
              title={partRange(p, media.sampleRate)}
              aria-label={`第 ${n + 1} 区段 · ${partRange(p, media.sampleRate)}`}
              tabIndex={-1}
              style={{ flexGrow: p.frames }}
              onClick={() => setChosen(n)}
            />
          ))}
        </div>
      </div>
      <div className="track-info">
        <IconButton label="上一区段" icon="left" size={16} onClick={() => setChosen(i - 1)} disabled={!i} />
        <select aria-label="当前转写区段" value={i} onChange={(e) => setChosen(Number(e.target.value))}>
          {parts.map((p, n) => (
            <option key={p.id} value={n}>
              第 {n + 1} 区段 · {partRange(p, media.sampleRate)}
            </option>
          ))}
        </select>
        <IconButton
          label="下一区段"
          icon="right"
          size={16}
          onClick={() => setChosen(i + 1)}
          disabled={i === parts.length - 1}
        />
        <span>{stateLabel(part.status)}</span>
        <span className="spacer" />
        {retryable(part) && (
          <button className="secondary" disabled={disabled} onClick={() => send(part.id)}>
            仅转写此段
          </button>
        )}
      </div>
      {part.error && <p className="notice error">{part.error}</p>}
      {part.body && (
        <details key={part.id}>
          <summary>服务返回的文字</summary>
          <p>{part.body}</p>
        </details>
      )}
    </div>
  );
}
