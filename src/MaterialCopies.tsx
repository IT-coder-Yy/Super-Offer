import { useCallback, useEffect, useState } from "react";
import { errorOf, request } from "./api";
import { bytesLabel, Dialog } from "./ui";

interface Copy {
  id: string;
  kind: "source" | "audio" | "voice";
  name: string;
  bytes: number | null;
  status: string;
}
interface Usage { entries: Copy[]; sourceBytes: number; audioBytes: number; voiceBytes: number; unknownSizes: number }
const kinds = {source:"项目", audio:"音频", voice:"临时录音"};
const states: Record<string,string> = {available:"本机可用", in_use:"正在使用", missing:"文件缺失", excluded_by_user:"备份未包含", cleaned:"已清理", cleanup_pending:"待完成清理", unlinked:"缺少录音记录", unreadable:"文件被占用或不可读"};
const copySize = (bytes: number | null) => bytes === null ? "占用未知" : bytesLabel(bytes);

export function MaterialCopies({ datasetId, revision, notify, reload }: {
  datasetId: string; revision: number; notify: (message: string, error?: boolean) => void; reload: () => Promise<unknown>;
}) {
  const [usage, setUsage] = useState<Usage | null>(null);
  const [selected, setSelected] = useState<Copy | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const read = useCallback(() => request<Usage>("material_usage", {datasetId}), [datasetId]);
  useEffect(() => {
    let live = true;
    void read().then((v) => { if (live) { setUsage(v); setError(""); } })
      .catch((e) => { if (live) setError(errorOf(e).message); });
    return () => { live = false; };
  }, [read, revision]);
  async function clean() {
    if (!selected || busy) return;
    setBusy(true);
    try {
      if (selected.kind === "voice") {
        await request("audio", {datasetId, command:{kind:"clean_voice",jobId:selected.id, confirmed:true}});
      } else {
        await request("clean_copy",{datasetId,assetId:selected.id,confirmed:true});
      }
      setSelected(null);
      setUsage(await read());
      await reload();
      notify("已清理所选本地副本。");
    } catch(e) { notify(errorOf(e).message,true); }
    finally { setBusy(false); }
  }
  return <section className="settings-section">
    <h2>本机副本占用</h2>
    {error && <p role="alert">{error}</p>}
    {usage && <>
      <p>项目 {bytesLabel(usage.sourceBytes)} · 音频 {bytesLabel(usage.audioBytes)} · 临时录音 {bytesLabel(usage.voiceBytes)}</p>
      {usage.unknownSizes > 0 && <p role="status">{usage.unknownSizes} 个副本暂时无法计量，以上合计只含已测字节。</p>}
      <p className="muted">清理后还能查看已保存的转写、报告和引用。重新分析完整材料时，需要重新导入。</p>
      {usage.entries.map((entry) => <div className="settings-section" key={entry.kind+entry.id}>
        <strong>{entry.name}</strong><p>{kinds[entry.kind]} · {copySize(entry.bytes)} · {states[entry.status]}</p>
        {["available","cleanup_pending"].includes(entry.status) &&
          <button disabled={busy} onClick={() => setSelected(entry)}>清理副本</button>}
      </div>)}
    </>}
    {selected && <Dialog title="确认清理应用副本" onCancel={() => setSelected(null)} busy={busy}
      actions={<><button disabled={busy} onClick={() => setSelected(null)}>保留</button><button disabled={busy} onClick={() => void clean()}>确认清理</button></>}>
      <p>{selected.name} · {copySize(selected.bytes)}</p>
      <p>{selected.kind === "voice" ? "将丢弃本题的临时录音，之后无法重试这段语音。" : "只删除应用数据目录中的副本。你选择导入的原件仍在原处。"}</p>
    </Dialog>}
  </section>;
}
