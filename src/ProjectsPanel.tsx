import { useCallback, useEffect, useRef, useState } from "react";
import { errorOf, request } from "./api";
import { SourcePreview } from "./SourcePreview";
import { Icon, IconButton } from "./Icons";
import { Dialog, Field, bytesLabel as formatBytes, formatDate } from "./ui";
import type { Evidence, SearchHit, Selection, SourceFile, SourceList, SourceVersion, S3PanelProps } from "./s3-types";

export function EvidenceView({ evidence }: { evidence: Evidence }) {
  return <div className="evidence">
    <p><strong>{evidence.path}</strong> · 第 {evidence.startLine}–{evidence.endLine} 行</p>
    <p className="muted small">固定材料版本 {evidence.sourceVersionId.slice(0, 8)} · 文件校验 {evidence.fileSha256.slice(0, 12)}</p>
    <pre style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{evidence.text || "（空行）"}</pre>
  </div>;
}

export function ProjectsPanel({ workspace, reload, notify, onDirty }: S3PanelProps) {
  const datasetId = workspace.state.datasetId;
  const [data, setData] = useState<SourceList | null>(null);
  const [selected, setSelected] = useState("");
  const [filePage, setFilePage] = useState<{ versionId: string; offset: number; rows: SourceFile[] } | null>(null);
  const [fileId, setFileId] = useState("");
  const [offset, setOffset] = useState(0);
  const [choice, setChoice] = useState<Selection | null>(null);
  const [name, setName] = useState("");
  const [refreshProject, setRefreshProject] = useState<string | null>(null);
  const [operation, setOperation] = useState("");
  const [busy, setBusy] = useState<{ token: string; label: string } | null>(null);
  const [query, setQuery] = useState("");
  const [result, setResult] = useState<{ versionId: string; scopeVersion: string; query: string; hits: SearchHit[] } | null>(null);
  const [scope, setScope] = useState<string | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const [cleanup, setCleanup] = useState(false);
  const alive = useRef(true);
  const picking = useRef(false);
  const pendingChoice = useRef<Selection | null>(null);
  const active = useRef<{ token: string; stopped: boolean } | null>(null);
  const currentDataset = useRef(datasetId);
  currentDataset.current = datasetId;
  const source = useCallback(<T,>(command: Record<string, unknown>) =>
    request<T>("source", { datasetId, command }), [datasetId]);
  const load = useCallback(async () => {
    const next = await source<SourceList>({ kind: "list" });
    if (!alive.current || currentDataset.current !== datasetId) return;
    setData(next);
    setSelected((id) => next.versions.some((v) => v.id === id) ? id : next.versions[0]?.id ?? "");
  }, [datasetId, source]);
  useEffect(() => {
    alive.current = true;
    void load().catch((e) => notify(errorOf(e).message, true));
    return () => {
      alive.current = false;
      const token = pendingChoice.current?.token ?? active.current?.token;
      if (token) void source({ kind: "cancel", token }).catch(() => undefined);
    };
  }, [load, notify, source]);
  useEffect(() => onDirty(!!choice || scope !== null || !!busy), [choice, scope, busy, onDirty]);
  useEffect(() => { setOffset(0); setFileId(""); setResult(null); }, [selected]);
  useEffect(() => {
    if (!selected) return;
    let cancelled = false;
    void source<SourceFile[]>({ kind: "files", versionId: selected, offset })
      .then((rows) => { if (!cancelled) setFilePage({ versionId: selected, offset, rows }); })
      .catch((e) => { if (!cancelled) notify(errorOf(e).message, true); });
    return () => { cancelled = true; };
  }, [selected, offset, source, notify]);
  const version = data?.versions.find((v) => v.id === selected);
  const asset = workspace.state.assets.find((a) => a.id === version?.assetId);
  const files = filePage?.versionId === selected && filePage.offset === offset ? filePage.rows : [];
  const canSearch = !busy && !!query.trim() && asset?.status === "available";
  const hits = result && result.versionId === selected && result.scopeVersion === version?.scopeVersion &&
    result.query === query.trim() && asset?.status === "available" ? result.hits : null;

  async function choose(isDirectory: boolean, project: SourceVersion | null = null) {
    if (picking.current || pendingChoice.current || active.current) return;
    picking.current = true;
    try {
      const result = await request<Selection | null>("source_select", { datasetId, isDirectory });
      if (!result) return;
      if (!alive.current || currentDataset.current !== datasetId) {
        await source({ kind: "cancel", token: result.token });
        return;
      }
      pendingChoice.current = result;
      setChoice(result);
      setName(project?.name ?? result.name.replace(/\.zip$/i, ""));
      setRefreshProject(project?.projectId ?? null);
      setOperation(crypto.randomUUID());
    } catch (e) { if (alive.current) notify(errorOf(e).message, true); }
    finally { picking.current = false; }
  }
  async function discardChoice() {
    if (choice) await source({ kind: "cancel", token: choice.token }).catch(() => undefined);
    pendingChoice.current = null;
    setChoice(null);
  }
  async function importProject() {
    if (active.current || !choice || !name.trim()) return;
    const token = choice.token;
    active.current = { token, stopped: false };
    pendingChoice.current = null;
    setBusy({ token, label: "正在只读导入…" });
    setChoice(null);
    try {
      const result = await source<SourceVersion>({ kind: "import", token, projectId: refreshProject, name: name.trim(), operationId: operation });
      if (!alive.current || currentDataset.current !== datasetId) return;
      await reload();
      await load();
      setSelected(result.id);
      notify("项目版本已保存。请核对排除／失败清单，并在外发前确认范围。");
    } catch (e) { if (alive.current) notify(errorOf(e).message, true); }
    finally { finishOperation(token); }
  }
  async function search() {
    if (!version || !canSearch || active.current || picking.current || pendingChoice.current) return;
    const token = crypto.randomUUID();
    active.current = { token, stopped: false };
    setBusy({ token, label: "正在本地检索…" });
    setResult(null);
    try {
      const hits = await source<SearchHit[]>({ kind: "search", versionId: version.id, query, token });
      if (alive.current && currentDataset.current === datasetId && active.current?.token === token && !active.current.stopped)
        setResult({ versionId: version.id, scopeVersion: version.scopeVersion, query: query.trim(), hits });
    } catch (e) { if (alive.current) notify(errorOf(e).message, true); }
    finally { finishOperation(token); }
  }
  function finishOperation(token: string) {
    if (active.current?.token !== token) return;
    active.current = null;
    if (alive.current) setBusy(null);
  }
  async function stop(token: string) {
    if (active.current?.token !== token) return;
    active.current.stopped = true;
    try { await source({ kind: "cancel", token }); }
    catch (e) { if (alive.current) notify(errorOf(e).message, true); }
  }
  async function saveScope(paths: string[], acknowledge: boolean) {
    if (!version) return;
    try {
      const updated = await source<SourceVersion>({ kind: "set_scope", versionId: version.id, expectedScopeVersion: version.scopeVersion, paths, confirmed: acknowledge });
      if (!alive.current || currentDataset.current !== datasetId) return;
      setData(previous => previous && { ...previous, versions: previous.versions.map(v => v.id === updated.id ? updated : v) });
      setScope(null);
      await reload();
      notify(paths.length ? "可外发范围已保存；后续场次使用本次授权。" : "外发授权已撤回，相关正在运行的调用已停止。");
    } catch (e) { notify(errorOf(e).message, true); }
  }
  const file = files.find(f => f.id === fileId);
  const available = asset?.status === "available";
  const importActions = (
    <div className="actions">
      <button className="primary" disabled={!!busy || !!choice} onClick={() => void choose(true)}>
        <Icon name="folder" size={16} />
        导入项目目录
      </button>
      <button className="secondary" disabled={!!busy || !!choice} onClick={() => void choose(false)}>
        <Icon name="archive" size={16} />
        导入项目 ZIP
      </button>
    </div>
  );
  return (
    <section className="project-page" aria-label="项目材料">
      <div className="page-tools">
        <p className="muted">完整项目留在本机，只读导入。不会运行源码、安装依赖或执行 README 指令。</p>
        {!!data?.versions.length && importActions}
      </div>
      {busy && (
        <div className="notice" role="status">
          {busy.label}{" "}
          <button className="secondary" onClick={() => void stop(busy.token)}>
            停止
          </button>
        </div>
      )}
      {!data ? (
        <p>正在读取材料…</p>
      ) : !data.versions.length ? (
        <div className="paper-card paper-empty">
          <div className="empty-badge">
            <Icon name="folder" size={36} />
          </div>
          <h2>还没有项目材料</h2>
          <p className="muted">
            选择源码目录或 ZIP，生成可检索的本地副本。导入后可逐项核对排除和读取失败的文件。
          </p>
          {importActions}
          <small>
            <Icon name="shield" size={15} />
            只有你授权的范围可用于模型分析
          </small>
        </div>
      ) : (
        version && (
          <>
            <div className="project-columns">
              <aside className="paper-card project-index" aria-label="文件清单">
                <h2>
                  <Icon name="folder" size={19} />
                  {version.name}
                </h2>
                <Field label="项目及固定版本">
                  <select
                    value={selected}
                    title={version.name + " · " + version.id}
                    onChange={(e) => setSelected(e.target.value)}
                    disabled={!!busy}
                  >
                    {data.versions.map((v) => (
                      <option key={v.id} value={v.id}>
                        {v.name} · {v.id.slice(0, 8)}
                      </option>
                    ))}
                  </select>
                </Field>
                <p className="muted">导入于 {formatDate(version.createdAt)}</p>
                <p className="muted">
                  可读 {version.readableFiles} / 清单 {version.totalFiles} 项
                </p>
                <div className="file-list">
                  {files.map((item) => (
                    <button
                      key={item.id}
                      aria-pressed={item.id === file?.id && !hits}
                      onClick={() => {
                        setFileId(item.id);
                        setResult(null);
                      }}
                    >
                      <Icon name="docs" size={15} />
                      <span>{item.path}</span>
                      {item.status !== "readable" && (
                        <small>{item.status === "excluded" ? "已排除" : "读取失败"}</small>
                      )}
                    </button>
                  ))}
                </div>
                {version.totalFiles > 200 && (
                  <div className="actions file-pages">
                    <IconButton
                      icon="left"
                      label="上一页"
                      disabled={!offset}
                      onClick={() => setOffset(Math.max(0, offset - 200))}
                    />
                    <span>
                      {files.length ? `${offset + 1}–${offset + files.length}` : "—"} / {version.totalFiles}
                    </span>
                    <IconButton
                      icon="right"
                      label="下一页"
                      disabled={!files.length || offset + files.length >= version.totalFiles}
                      onClick={() => setOffset(offset + 200)}
                    />
                  </div>
                )}
                <small>
                  原内容 {formatBytes(version.sourceBytes)}　·　应用副本{" "}
                  {asset ? formatBytes(asset.bytes) : "未知"}
                </small>
              </aside>
              <article className="paper-card project-reader">
                <form
                  className="actions search-source"
                  onSubmit={(e) => {
                    e.preventDefault();
                    void search();
                  }}
                >
                  <label className="searchfield">
                    <Icon name="search" size={16} />
                    <input
                      type="search"
                      aria-label="本地检索关键词"
                      value={query}
                      onChange={(e) => setQuery(e.target.value)}
                      placeholder="搜索路径、函数名或关键词，以空格分隔"
                    />
                  </label>
                  <button className="secondary" disabled={!canSearch}>
                    检索固定材料
                  </button>
                </form>
                {!available ? (
                  <p className="notice error">
                    完整材料副本不可用。已保存的报告和引用片段仍保留，无法全量复查项目。
                  </p>
                ) : hits ? (
                  <section className="source-results">
                    <div className="section-title">
                      <h3>检索结果 · {hits.length}</h3>
                      <button className="ghost" onClick={() => setResult(null)}>
                        返回文件
                      </button>
                    </div>
                    {!hits.length && (
                      <p className="muted">没有命中当前关键词。可以更换关键词或从左侧查看文件。</p>
                    )}
                    {hits.map((hit, index) => (
                      <details key={hit.evidence.id} open={index === 0}>
                        <summary>
                          {hit.evidence.path} · {hit.evidence.startLine}–{hit.evidence.endLine} 行 ·{" "}
                          {hit.allowed ? "在外发范围内" : "仅本地可见"}
                        </summary>
                        <EvidenceView evidence={hit.evidence} />
                      </details>
                    ))}
                  </section>
                ) : !file ? (
                  <div className="empty-file">
                    <Icon name="docs" size={26} />
                    <h3>从清单选择文件</h3>
                    <p>在这里查看导入时的内容，原目录后续修改不会影响已保存版本。</p>
                  </div>
                ) : file.status !== "readable" ? (
                  <div className="empty-file">
                    <h3>{file.path}</h3>
                    <p>
                      {file.status === "excluded" ? "已排除" : "读取失败"} · {file.reason} ·{" "}
                      {formatBytes(file.bytes)}
                    </p>
                  </div>
                ) : (
                  <SourcePreview key={file.id} datasetId={datasetId} versionId={version.id} file={file} />
                )}
                <section className="file-scope">
                  <h3>
                    <Icon name="shield" size={17} />
                    外发范围
                  </h3>
                  <p>
                    {version.allowedPaths.length
                      ? "已授权范围　" + version.allowedPaths.join("、")
                      : "尚未授权向模型发送项目内容。本地检索不需要外发授权。"}
                  </p>
                  <div className="actions">
                    {!!version.allowedPaths.length && (
                      <button
                        className="secondary"
                        disabled={!!busy}
                        onClick={() => void saveScope([], false)}
                      >
                        撤回外发授权
                      </button>
                    )}
                    <button
                      className="primary"
                      disabled={!!busy || !available}
                      onClick={() => {
                        setScope(version.allowedPaths.join("\n"));
                        setConfirmed(false);
                      }}
                    >
                      确认外发范围
                    </button>
                  </div>
                </section>
              </article>
            </div>
            <div className="actions version-actions">
              <button className="secondary" disabled={!!busy} onClick={() => void choose(true, version)}>
                从目录刷新为新版本
              </button>
              <button className="secondary" disabled={!!busy} onClick={() => void choose(false, version)}>
                从 ZIP 刷新为新版本
              </button>
              <span className="spacer" />
              <button className="ghost" disabled={!!busy || !available} onClick={() => setCleanup(true)}>
                清理完整副本
              </button>
            </div>
            <p className="muted small">
              如需补选默认排除目录中的资料，可单独导入该目录。仍会排除可识别凭证，请在外发前核对范围。
            </p>
          </>
        )
      )}
      {data && (
        <p className="muted small">
          最多 {data.limits.files.toLocaleString()} 个条目，单文件 {formatBytes(data.limits.fileBytes)}
          ，读取总量 {formatBytes(data.limits.totalBytes)}。{data.limits.encoding}。
        </p>
      )}
      {choice && (
        <Dialog
          title={refreshProject ? "保存项目新版本" : "导入项目"}
          onCancel={() => void discardChoice()}
          actions={
            <>
              <button onClick={() => void discardChoice()}>取消</button>
              <button className="primary" disabled={!name.trim()} onClick={() => void importProject()}>
                只读导入
              </button>
            </>
          }
        >
          <p>
            已选择：{choice.name}（{choice.isDirectory ? "目录" : "ZIP"}）
          </p>
          <Field label="项目名称">
            <input value={name} onChange={(e) => setName(e.target.value)} maxLength={200} />
          </Field>
          <p>
            保留可读源码副本并生成文件清单；默认排除秘密、依赖、构建产物及 Git 历史。此操作不会授权全量外发。
          </p>
        </Dialog>
      )}
      {scope !== null && version && (
        <Dialog
          title="确认项目可外发范围"
          onCancel={() => setScope(null)}
          actions={
            <>
              <button onClick={() => setScope(null)}>取消</button>
              <button
                className="primary"
                disabled={!confirmed || !scope.trim()}
                onClick={() =>
                  void saveScope(
                    scope
                      .split(/\r?\n/)
                      .map((s) => s.trim())
                      .filter(Boolean),
                    true,
                  )
                }
              >
                保存外发范围
              </button>
            </>
          }
        >
          <p>
            项目：{version.name} · 版本 {version.id.slice(0, 8)}
            。面试只选取任务需要的相关片段，完整导入不等于全仓发送。
          </p>
          <Field label="允许的路径" hint="每行一个文件路径或以 / 结尾的目录；* 表示本版全部已读取文件。">
            <textarea
              rows={7}
              value={scope}
              onChange={(e) => setScope(e.target.value)}
              placeholder="src/&#10;README.md"
            />
          </Field>
          <p className="muted">
            聊天服务：{workspace.state.providers.find((p) => p.purpose === "chat")?.name || "尚未配置"}
            。可在场次中查看实际发送内容。
          </p>
          <label className="check">
            <input type="checkbox" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} />
            我已核对范围，允许向自己配置的聊天服务发送其中相关片段。
          </label>
        </Dialog>
      )}
      {cleanup && version && (
        <Dialog
          title="清理完整项目副本"
          onCancel={() => setCleanup(false)}
          actions={
            <>
              <button onClick={() => setCleanup(false)}>取消</button>
              <button
                onClick={async () => {
                  try {
                    await source({ kind: "cleanup", versionId: version.id, confirmed: true });
                    setCleanup(false);
                    await reload();
                    await load();
                    notify("完整应用副本已清理，原项目与已保存证据保留。");
                  } catch (e) {
                    notify(errorOf(e).message, true);
                  }
                }}
              >
                确认清理应用副本
              </button>
            </>
          }
        >
          <p>
            只清理 {version.name}{" "}
            的当前应用副本，不删除原目录／ZIP。旧报告和引用片段保留，但无法再全量复查。重新分析完整项目需要重新导入。
          </p>
        </Dialog>
      )}
    </section>
  );
}
