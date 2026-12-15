import { useEffect, useMemo, useState } from "react";
import { errorOf, request } from "./api";
import type { SourceFile } from "./s3-types";
import { bytesLabel } from "./ui";
import { Icon } from "./Icons";

const pageSize = 120;

// 只为当前文件渲染一页行号。大文件、长行也按纯文本展示。
function CodePage({ content, file }: { content: string; file: SourceFile }) {
  const [page, setPage] = useState(0);
  const start = page * pageSize;
  const pages = useMemo(() => {
    const offsets = [0];
    for (let index = 0, line = 0; index < content.length; index++) {
      if (content[index] === "\n" && ++line % pageSize === 0) offsets.push(index + 1);
    }
    return offsets;
  }, [content]);
  const lines = content
    .slice(pages[page], pages[page + 1])
    .split(/\r?\n/, Math.min(pageSize, file.lines - start));
  return (
    <>
      <div className="section-title file-info">
        <h3>{file.path}</h3>
        <small>
          {bytesLabel(file.bytes)}　·　第 {start + 1}–{start + lines.length} 行
        </small>
      </div>
      <pre key={page} className="source-code" aria-label="只读代码" tabIndex={0}>
        {lines.map((line, i) => (
          <span data-line={start + i + 1} key={i}>
            {line || " "}
            {"\n"}
          </span>
        ))}
      </pre>
      <div className="actions file-pages">
        <small>文件校验　{file.sha256.slice(0, 12)}</small>
        <span className="spacer" />
        {file.lines > pageSize && (
          <>
            <button className="secondary" disabled={!page} onClick={() => setPage(page - 1)}>
              上一段
            </button>
            <span>
              {page + 1} / {Math.ceil(file.lines / pageSize)}
            </span>
            <button
              className="secondary"
              disabled={start + pageSize >= file.lines}
              onClick={() => setPage(page + 1)}
            >
              下一段
            </button>
          </>
        )}
      </div>
    </>
  );
}

export function SourcePreview({
  datasetId,
  versionId,
  file,
}: {
  datasetId: string;
  versionId: string;
  file: SourceFile;
}) {
  const [content, setContent] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [attempt, retry] = useState(0);
  useEffect(() => {
    let live = true;
    setError("");
    request<string>("source", { datasetId, command: { kind: "preview", versionId, fileId: file.id } })
      .then((text) => {
        if (live) setContent(text);
      })
      .catch((e) => {
        if (live) setError(errorOf(e).message);
      });
    return () => {
      live = false;
    };
  }, [datasetId, versionId, file.id, attempt]);
  if (error)
    return (
      <div role="alert" className="notice error">
        {error}{" "}
        <button className="secondary" onClick={() => retry(attempt + 1)}>
          重新读取
        </button>
      </div>
    );
  if (content === null)
    return (
      <p className="muted" role="status">
        正在核对本地副本…
      </p>
    );
  return content ? (
    <CodePage content={content} file={file} />
  ) : (
    <p className="empty-file">
      <Icon name="docs" />
      {file.path} 是空文件。
    </p>
  );
}
