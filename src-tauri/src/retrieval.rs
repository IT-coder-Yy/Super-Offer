use crate::{
    domain::*,
    source::{Evidence, SourceFile, SourceVersion, allows, decode, files_for},
    store::{Store, digest, encode, get},
};
use rusqlite::{Connection, params};
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::{
    cmp::Reverse,
    fs::File,
    io::{Read, Seek, SeekFrom},
    path::PathBuf,
    sync::atomic::{AtomicBool, Ordering},
};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchHit {
    pub evidence: Evidence,
    pub score: usize,
    pub allowed: bool,
}
pub struct SearchSource {
    pub version: SourceVersion,
    pub files: Vec<SourceFile>,
    path: PathBuf,
    sha256: String,
    bytes: u64,
    _reader: std::sync::Arc<()>,
}
pub fn prepare(store: &Store, version_id: &str) -> Result<SearchSource> {
    let version: SourceVersion = get(&store.conn, "source_versions", version_id)?;
    let asset: FileAsset = get(&store.conn, "assets", &version.asset_id)?;
    Ok(SearchSource {
        _reader: store.borrow_asset(&asset.id),
        files: files_for(&store.conn, version_id)?,
        path: store.asset_path(&asset)?,
        version,
        sha256: asset.sha256,
        bytes: asset.bytes,
    })
}
fn cancelled(flag: &AtomicBool) -> Result<()> {
    if flag.load(Ordering::SeqCst) {
        Err(AppError::new("CANCELLED", "本地检索已停止。"))
    } else {
        Ok(())
    }
}
fn literal_matches(text: &str, lower: &str, term: &str) -> bool {
    if term.len() > 2 || !term.bytes().all(|b| b.is_ascii_alphanumeric()) {
        return lower.contains(term);
    }
    let bytes = text.as_bytes();
    bytes.windows(term.len()).enumerate().any(|(start, part)| {
        if !part.eq_ignore_ascii_case(term.as_bytes()) {
            return false;
        }
        let end = start + part.len();
        let before = start == 0
            || !bytes[start - 1].is_ascii_alphanumeric()
            || (bytes[start - 1].is_ascii_lowercase() && bytes[start].is_ascii_uppercase());
        let after = end == bytes.len()
            || !bytes[end].is_ascii_alphanumeric()
            || (bytes[end - 1].is_ascii_lowercase() && bytes[end].is_ascii_uppercase())
            || (bytes[end - 1].is_ascii_uppercase()
                && bytes[end].is_ascii_uppercase()
                && bytes.get(end + 1).is_some_and(u8::is_ascii_lowercase));
        before && after
    })
}
fn verified_archive(input: &SearchSource, cancel: &AtomicBool) -> Result<zip::ZipArchive<File>> {
    let mut file = File::open(&input.path)?;
    if file.metadata()?.len() != input.bytes {
        return Err(AppError::new("MATERIAL_CHANGED", "项目副本大小已改变。"));
    }
    let mut hash = Sha256::new();
    let mut buffer = [0; 64 * 1024];
    loop {
        cancelled(cancel)?;
        let n = file.read(&mut buffer)?;
        if n == 0 {
            break;
        }
        hash.update(&buffer[..n]);
    }
    if format!("{:x}", hash.finalize()) != input.sha256 {
        return Err(AppError::new(
            "MATERIAL_CHANGED",
            "项目副本校验失败，未读取内容。",
        ));
    }
    file.seek(SeekFrom::Start(0))?;
    Ok(zip::ZipArchive::new(file)?)
}

fn read_entry(archive: &mut zip::ZipArchive<File>, entry: &SourceFile) -> Result<String> {
    let mut archived = archive.by_name(&entry.path)?;
    if archived.size() != entry.bytes || archived.size() > crate::source::MAX_FILE_BYTES {
        return Err(AppError::new(
            "MATERIAL_CHANGED",
            "项目文件清单与副本不一致。",
        ));
    }
    let mut bytes = Vec::new();
    archived
        .by_ref()
        .take(crate::source::MAX_FILE_BYTES + 1)
        .read_to_end(&mut bytes)?;
    if digest(&bytes) != entry.sha256 {
        return Err(AppError::new("MATERIAL_CHANGED", "项目文件哈希校验失败。"));
    }
    decode(&bytes)
}

/// 只读已导入的副本。前端只传清单标识，不能指定本机路径。
pub fn preview(input: &SearchSource, file_id: &str) -> Result<String> {
    let entry = input.files.iter().find(|f| {
        f.id == file_id && f.source_version_id == input.version.id && f.status == "readable"
    }).ok_or_else(|| AppError::invalid("该文件不在本版可读取的清单内。"))?;
    let mut archive = verified_archive(input, &AtomicBool::new(false))?;
    read_entry(&mut archive, entry)
}

pub fn scan(
    input: &SearchSource,
    query: &str,
    limit: usize,
    external: bool,
    cancel: &AtomicBool,
) -> Result<Vec<SearchHit>> {
    text(query, "检索关键词", true, 2000)?;
    let terms = query
        .split(|c: char| {
            c.is_whitespace() || ['，', ',', '；', ';', '/', '\\', ':', '：'].contains(&c)
        })
        .filter(|s| !s.is_empty())
        .take(24)
        .map(str::to_lowercase)
        .collect::<Vec<_>>();
    if terms.is_empty() {
        return Err(AppError::invalid("请提供文字或标识符作为检索关键词。"));
    }
    let mut archive = verified_archive(input, cancel)?;
    let mut hits = Vec::new();
    for entry in input.files.iter().filter(|f| f.status == "readable") {
        cancelled(cancel)?;
        let allowed = allows(&input.version, &entry.path);
        if external && !allowed {
            continue;
        }
        let content = read_entry(&mut archive, entry)?;
        let lines = content.lines().collect::<Vec<_>>();
        let path_lower = entry.path.to_lowercase();
        let source_file = path_lower.rsplit_once('.').is_some_and(|(_, extension)| {
            [
                "rs", "py", "pyi", "ts", "tsx", "js", "jsx", "mjs", "cjs", "java", "go", "c", "h",
                "cpp", "hpp", "cs", "swift", "kt", "rb", "php", "scala",
            ]
            .contains(&extension)
        });
        let source_score = if source_file { 100 } else { 0 };
        let path_score = terms
            .iter()
            .filter(|t| literal_matches(&entry.path, &path_lower, t))
            .count()
            * 5;
        let mut positions = Vec::new();
        // 查询最多 24 个词，每一位记录该行命中的一个词。
        let mut line_terms = vec![0u32; lines.len()];
        for (index, line) in lines.iter().enumerate() {
            if index.is_multiple_of(128) {
                cancelled(cancel)?;
            }
            let lower = line.to_lowercase();
            for (bit, term) in terms.iter().enumerate() {
                if literal_matches(line, &lower, term) {
                    line_terms[index] |= 1 << bit;
                }
            }
            let score = line_terms[index].count_ones() as usize;
            if score > 0 {
                // shortcut: keyword declarations outrank calls; this is a literal search, not an AST index.
                let tokens = lower
                    .split(|c: char| !c.is_alphanumeric() && c != '_')
                    .filter(|s| !s.is_empty())
                    .collect::<Vec<_>>();
                let definition = source_file
                    && tokens.windows(2).any(|pair| {
                        [
                            "fn",
                            "def",
                            "class",
                            "function",
                            "struct",
                            "enum",
                            "trait",
                            "interface",
                            "type",
                            "const",
                            "let",
                            "var",
                        ]
                        .contains(&pair[0])
                            && terms.iter().any(|term| term == pair[1])
                    });
                positions.push((
                    index,
                    score + path_score + source_score + if definition { 1000 } else { 0 },
                    definition,
                ));
            }
        }
        if positions.is_empty() && path_score > 0 && !lines.is_empty() {
            positions.push((0, path_score + source_score, false));
        }
        let mut covered = 0u32;
        let mut ranges = Vec::<std::ops::Range<usize>>::new();
        let mut rank = usize::MAX;
        for _ in 0..3 {
            let mut best = None;
            let shown = |i: &usize| ranges.iter().any(|r| r.contains(i));
            for &(line, score, definition) in &positions {
                if shown(&line) {
                    continue;
                }
                let start = line.saturating_sub(3);
                let end = (line + 7).min(lines.len());
                // 调用不能代替定义。按整段能补上的词和重复的行数选取。
                let mask = line_terms[start..end].iter().fold(0, |a, b| a | b);
                let fresh = (mask & !covered).count_ones();
                let mut overlap = (start..end).filter(shown).count();
                // 补新词时优先分开的命中，补上下文时再比较具体重叠行数。
                let mut gap = 0;
                if let Some(hit) = (start..end).find(|&i| line_terms[i] & !covered != 0) {
                    overlap = overlap.min(1);
                    gap = ranges
                        .iter()
                        .map(|r| hit.abs_diff(hit.clamp(r.start, r.end - 1)))
                        .min()
                        .unwrap_or(0);
                }
                // 避免刚好截在另一处命中行，丢掉紧随其后的代码。
                let complete = end == lines.len() || line_terms[end - 1] == 0;
                let priority = (definition, fresh, Reverse(overlap), complete, score, gap);
                if best.as_ref().is_some_and(|(key, _)| *key >= priority) {
                    continue;
                }
                let excerpt = lines[start..end].join("\n");
                if excerpt.len() <= 32_000 {
                    best = Some((priority, (start, end, score, mask, excerpt)));
                }
            }
            let Some((_, (start, end, score, mask, excerpt))) = best else {
                break;
            };
            ranges.push(start..end);
            covered |= mask;
            let evidence_hash = digest(excerpt.as_bytes());
            let evidence_id = digest(
                encode(&(
                    input.version.id.as_str(),
                    entry.path.as_str(),
                    start + 1,
                    end,
                    &evidence_hash,
                ))?
                .as_bytes(),
            );
            let hit = SearchHit {
                evidence: Evidence {
                    id: evidence_id,
                    source_version_id: input.version.id.clone(),
                    path: entry.path.clone(),
                    file_sha256: entry.sha256.clone(),
                    start_line: start + 1,
                    end_line: end,
                    text: excerpt,
                    sha256: evidence_hash,
                },
                score,
                allowed,
            };
            // 项目内截取时，补位片段不能靠原分反超前面选中的片段。
            rank = rank.min(score);
            hits.push((rank, hit));
        }
    }
    hits.sort_by(|(rank_a, a), (rank_b, b)| {
        rank_b
            .cmp(rank_a)
            .then_with(|| a.evidence.path.cmp(&b.evidence.path))
    });
    hits.truncate(limit.min(40));
    Ok(hits.into_iter().map(|(_, hit)| hit).collect())
}

// 跨项目合并使用原分，同分按路径、行号、材料版本排序。
pub(crate) fn keep_best(hits: &mut Vec<SearchHit>, limit: usize) {
    hits.sort_by(|a, b| {
        b.score
            .cmp(&a.score)
            .then_with(|| a.evidence.path.cmp(&b.evidence.path))
            .then(a.evidence.start_line.cmp(&b.evidence.start_line))
            .then_with(|| a.evidence.source_version_id.cmp(&b.evidence.source_version_id))
    });
    hits.truncate(limit);
}
pub fn persist(conn: &Connection, hits: &[SearchHit]) -> Result<()> {
    for hit in hits {
        crate::source::validate_evidence(conn, &hit.evidence)?;
        conn.execute("INSERT INTO evidence(id,source_version_id,data) VALUES(?1,?2,?3) ON CONFLICT(id) DO NOTHING",
            params![hit.evidence.id, hit.evidence.source_version_id, encode(&hit.evidence)?])?;
    }
    Ok(())
}
pub fn search(
    store: &Store,
    version_id: &str,
    query: &str,
    limit: usize,
    external: bool,
) -> Result<Vec<SearchHit>> {
    let input = prepare(store, version_id)?;
    let results = scan(&input, query, limit, external, &AtomicBool::new(false))?;
    persist(&store.conn, &results)?;
    Ok(results)
}
