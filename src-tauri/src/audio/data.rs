use super::media::{self, Media};
use crate::safe_fs::{Entry, SafeDir};
use crate::{
    domain::*,
    interview::InterviewSession,
    s4::BusinessLink,
    store::{Store, bump, digest, encode, get, list},
};
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};
use std::{
    collections::{HashMap, HashSet},
    ffi::OsString,
    fs::{self, File},
    io::Seek,
    path::{Path, PathBuf},
};

fn validate_asr_body(task: &ModelTask) -> std::result::Result<(), &'static str> {
    if task.content.len() > 50_000 || task.content.contains('\0') {
        Err("该片回复超长或包含无效字符；完整回复保留在模型任务中。")
    } else if task.status == "completed" && task.content.trim().is_empty() {
        Err("服务未返回可辨文字。")
    } else {
        Ok(())
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Part {
    pub id: String,
    pub start_frame: u64,
    pub frames: u64,
    pub status: String,
    pub task_id: Option<String>,
    pub body: String,
    // 当前正文与用户上次采用的不同时，保留上次正文的摘要。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) prior_inserted_hash: Option<String>,
    pub error: Option<String>,
}
impl Part {
    fn validate_receipt(
        &self,
        conn: &Connection,
        job: &Job,
        owners: &mut HashMap<String, (String, String)>,
    ) -> Result<()> {
        if self.prior_inserted_hash.as_ref().is_some_and(|hash| {
            job.kind != "voice"
                || !job.inserted
                || job.inserted_part(&self.id)
                || hash.len() != 64
                || !hash.bytes().all(|b| b.is_ascii_hexdigit())
        }) {
            return Err(AppError::invalid("语音分段与上次回填记录不一致。"));
        }
        let valid = if let Some(id) = &self.task_id {
            let owner = owners
                .entry(id.clone())
                .or_insert_with(|| (job.id.clone(), self.id.clone()));
            if owner.0 != job.id || owner.1 != self.id {
                return Err(AppError::invalid(
                    "同一转写任务回执不能属于不同的音频区段。",
                ));
            }
            let task: ModelTask = get(conn, "tasks", id)?;
            task.purpose == Purpose::Asr
                && task.input.asset_id == job.asset_id
                && task
                    .versions
                    .iter()
                    .any(|v| v.kind == "audio_job" && v.id == job.id)
                && (self.status != "completed"
                    || (task.status == "completed"
                        && self.body == task.content
                        && !self.body.trim().is_empty()))
        } else {
            !matches!(self.status.as_str(), "running" | "completed")
        };
        if !valid {
            return Err(AppError::invalid("音频区段与转写任务回执不一致。"));
        }
        Ok(())
    }
    pub(super) fn accept(&mut self, task: &ModelTask, inserted: &mut Option<Vec<String>>) {
        self.task_id = Some(task.id.clone());
        self.status = task.status.clone();
        self.error = task.error.as_ref().map(|e| e.message.clone());
        if let Err(message) = validate_asr_body(task) {
            self.status = "failed".into();
            self.error = Some(message.into());
        } else if !task.content.trim().is_empty() {
            if self.body != task.content
                && let Some(ids) = inserted
            {
                if let Some(index) = ids.iter().position(|id| id == &self.id) {
                    self.prior_inserted_hash = Some(digest(self.body.as_bytes()));
                    ids.remove(index);
                } else if self
                    .prior_inserted_hash
                    .as_ref()
                    .is_some_and(|hash| hash.eq_ignore_ascii_case(&digest(task.content.as_bytes())))
                {
                    self.prior_inserted_hash = None;
                    ids.push(self.id.clone());
                }
            }
            self.body.clone_from(&task.content);
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Job {
    pub id: String,
    pub kind: String,
    pub asset_id: Option<String>,
    pub title: String,
    pub link: BusinessLink,
    pub turn_id: Option<String>,
    pub revision: u64,
    pub created_at: String,
    pub status: String,
    pub parts: Vec<Part>,
    pub media: Option<Media>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub waveform: Vec<u8>,
    pub current_transcript_version_id: Option<String>,
    pub review_context: Option<String>,
    pub coverage_note: String,
    pub inserted: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub inserted_part_ids: Option<Vec<String>>,
    pub answer_id: Option<String>,
    pub has_temporary_file: bool,
    pub error: Option<String>,
}
impl Job {
    pub fn new(kind: &str, title: String, link: BusinessLink) -> Self {
        Self {
            id: id(),
            kind: kind.into(),
            asset_id: None,
            title,
            link,
            turn_id: None,
            revision: 0,
            created_at: now(),
            status: "ready".into(),
            parts: vec![],
            media: None,
            waveform: Vec::new(),
            current_transcript_version_id: None,
            review_context: None,
            coverage_note: media::UNKNOWN_COVERAGE.into(),
            inserted: false,
            inserted_part_ids: None,
            answer_id: None,
            has_temporary_file: false,
            error: None,
        }
    }
    pub fn add_part(&mut self, start: u64, samples: &[i16]) {
        let status = if samples.iter().all(|&s| s == 0) {
            "silent"
        } else {
            "pending"
        };
        self.parts.push(Part {
            id: id(),
            start_frame: start,
            frames: samples.len() as u64,
            status: status.into(),
            task_id: None,
            body: String::new(),
            prior_inserted_hash: None,
            error: None,
        });
    }
    pub fn save(&mut self, conn: &Connection) -> Result<()> {
        self.revision += 1;
        conn.execute("INSERT INTO audio_jobs(id,asset_id,data) VALUES(?1,?2,?3) ON CONFLICT(id) DO UPDATE SET data=excluded.data",
            params![self.id,self.asset_id,encode(self)?])?;
        bump(conn)
    }
    pub fn check(&self, revision: u64) -> Result<()> {
        if revision == self.revision {
            Ok(())
        } else {
            Err(AppError::new(
                "VERSION_CONFLICT",
                "音频记录已变化，请刷新后再试。",
            ))
        }
    }
    pub fn voice_text(&self) -> String {
        self.parts
            .iter()
            .filter(|p| !p.body.is_empty())
            .map(|p| p.body.as_str())
            .collect::<Vec<_>>()
            .join("\n")
    }
    pub fn inserted_part(&self, id: &str) -> bool {
        self.inserted_part_ids
            .as_ref()
            .map_or(self.inserted, |ids| ids.iter().any(|p| p == id))
    }
    pub fn pending_text(&self) -> Vec<&Part> {
        self.parts
            .iter()
            .filter(|p| !p.body.trim().is_empty() && !self.inserted_part(&p.id))
            .collect()
    }
    fn needs_voice_decision(&self, sending: bool) -> bool {
        !matches!(
            self.status.as_str(),
            "discarded" | "sent" | "cleanup_pending"
        ) && (self.status == "recording"
            || self.status == "running"
            || !self.pending_text().is_empty()
            || (self.has_temporary_file
                && (!sending
                    || !self.inserted
                    || self.parts.iter().any(|p| {
                        matches!(
                            p.status.as_str(),
                            "pending" | "failed" | "interrupted" | "cancelled"
                        )
                    }))))
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Segment {
    pub id: String,
    pub speaker: String,
    pub source: String,
    pub text: String,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Transcript {
    pub id: String,
    pub job_id: String,
    pub parent_id: Option<String>,
    pub created_at: String,
    pub corrected: bool,
    pub segments: Vec<Segment>,
    pub coverage_note: String,
    pub link: BusinessLink,
    pub parts: Vec<Part>,
}
impl Transcript {
    // 旧版重试写出的同一份自动稿只有版本 ID 和创建时间可以不同。
    fn same_asr_checkpoint(&self, other: &Self) -> bool {
        !self.corrected
            && !other.corrected
            && self.job_id == other.job_id
            && self.parent_id == other.parent_id
            && self.link == other.link
            && self.coverage_note == other.coverage_note
            && self.segments == other.segments
            && self.parts == other.parts
            && self.parts.iter().any(|p| p.task_id.is_some())
    }
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Review {
    pub id: String,
    pub transcript_version_id: String,
    pub task_id: String,
    pub created_at: String,
    pub points: Vec<ReviewPoint>,
    pub corrected: bool,
}

pub(super) fn publish_review(
    conn: &Connection,
    job: &str,
    t: &Transcript,
    task: &ModelTask,
) -> Result<()> {
    if task.purpose != Purpose::Chat
        || task.status != "completed"
        || t.job_id != job
        || !task
            .versions
            .iter()
            .any(|v| v.kind == "transcript_version" && v.id == t.id)
    {
        return Err(AppError::invalid("复盘任务与锁定稿本不一致。"));
    }
    let exists: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM audio_reviews WHERE json_extract(data,'$.taskId')=?1)",
        [&task.id],
        |r| r.get(0),
    )?;
    if !exists {
        let review = Review {
            id: id(),
            transcript_version_id: t.id.clone(),
            task_id: task.id.clone(),
            created_at: task.updated_at.clone(),
            points: review_points(&task.content, t)?,
            corrected: t.corrected,
        };
        conn.execute(
            "INSERT INTO audio_reviews(id,transcript_version_id,data) VALUES(?1,?2,?3)",
            params![review.id, t.id, encode(&review)?],
        )?;
    }
    Ok(())
}
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct ReviewPoint {
    pub kind: String,
    pub segment_id: String,
    pub quote: String,
    pub text: String,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ReviewReply {
    points: Vec<ReviewPoint>,
}
pub(super) fn review_points(raw: &str, t: &Transcript) -> Result<Vec<ReviewPoint>> {
    let bad_format = || {
        AppError::new(
            "REVIEW_FORMAT",
            "模型返回的复盘格式不正确。稿本已保留，可重新生成或更换支持 JSON 的聊天模型。",
        )
    };
    let bad_evidence = || {
        AppError::new(
            "REVIEW_EVIDENCE",
            "无法在稿本中核实模型引用的原话或来源。稿本已保留，可重新生成复盘。",
        )
    };
    let value = raw.trim();
    let value = value
        .strip_prefix("```json")
        .and_then(|s| s.strip_suffix("```"))
        .unwrap_or(value);
    let points = serde_json::from_str::<ReviewReply>(value)
        .map_err(|_| bad_format())?
        .points;
    if points.is_empty() || points.len() > 80 {
        return Err(bad_format());
    }
    for p in &points {
        if p.text.trim().is_empty() || p.text.len() > 12_000 || p.quote.trim().is_empty() {
            return Err(bad_format());
        }
        let segment = t
            .segments
            .iter()
            .find(|s| s.id == p.segment_id)
            .ok_or_else(bad_evidence)?;
        if !segment.text.contains(&p.quote) {
            return Err(bad_evidence());
        }
        match p.kind.as_str() {
            "ai_inference" | "practice" => {}
            "recruiter_feedback"
                if segment.source == "recruiter_feedback"
                    && segment.speaker.trim() != "未知"
                    && p.text == p.quote => {}
            "recruiter_feedback" => return Err(bad_evidence()),
            _ => return Err(bad_format()),
        }
    }
    Ok(points)
}

pub(super) fn validate_segments(segments: &[Segment]) -> Result<()> {
    if segments.len() > 600 {
        return Err(AppError::invalid("转写稿最多含 600 段。"));
    }
    let mut ids = HashSet::new();
    let mut total = 0;
    for s in segments {
        uuid::Uuid::parse_str(&s.id).map_err(|_| AppError::invalid("稿段标识不正确。"))?;
        if !ids.insert(&s.id)
            || !matches!(
                s.source.as_str(),
                "transcription" | "user_recollection" | "recruiter_feedback"
            )
        {
            return Err(AppError::invalid("稿段重复或来源无效。"));
        }
        text(&s.speaker, "说话人", true, 100)?;
        text(&s.text, "稿段", false, 50_000)?;
        total += s.text.len();
    }
    if total > MAX_TEXT {
        return Err(AppError::invalid("完整稿本超过文字上限。"));
    }
    Ok(())
}
fn latest_version_id(conn: &Connection, job_id: &str) -> Result<Option<String>> {
    Ok(conn
        .query_row(
            "SELECT id FROM transcript_versions WHERE job_id=?1 ORDER BY rowid DESC LIMIT 1",
            [job_id],
            |r| r.get(0),
        )
        .optional()?)
}

pub(super) fn save_version(
    conn: &Connection,
    job: &mut Job,
    segments: Vec<Segment>,
    corrected: bool,
) -> Result<Transcript> {
    validate_segments(&segments)?;
    let v = Transcript {
        id: id(),
        job_id: job.id.clone(),
        parent_id: job.current_transcript_version_id.clone(),
        created_at: now(),
        corrected,
        segments,
        coverage_note: job.coverage_note.clone(),
        link: job.link.clone(),
        parts: job.parts.clone(),
    };
    let latest = latest_version_id(conn, &job.id)?;
    if latest != v.parent_id {
        if job.kind == "file"
            && let Some(id) = latest
        {
            let saved: Transcript = get(conn, "transcript_versions", &id)?;
            if v.same_asr_checkpoint(&saved) {
                job.current_transcript_version_id = Some(id);
                return Ok(saved);
            }
        }
        return Err(AppError::new(
            "VERSION_CONFLICT",
            "当前版本与已有稿本不一致，已保留原稿，请核对版本。",
        ));
    }
    conn.execute(
        "INSERT INTO transcript_versions(id,job_id,data) VALUES(?1,?2,?3)",
        params![v.id, job.id, encode(&v)?],
    )?;
    job.current_transcript_version_id = Some(v.id.clone());
    Ok(v)
}

// 自动重试只补充尚未有文字的段。已有的校正、说话人和手工说明随新版本保留。
pub(super) fn checkpoint(conn: &Connection, job: &mut Job) -> Result<()> {
    if job.kind == "voice" {
        return Ok(());
    }
    let old = job
        .current_transcript_version_id
        .as_ref()
        .map(|id| get::<Transcript>(conn, "transcript_versions", id))
        .transpose()?;
    let mut segments = old.as_ref().map(|v| v.segments.clone()).unwrap_or_default();
    for p in &job.parts {
        if p.body.is_empty() {
            continue;
        }
        if let Some(segment) = segments.iter_mut().find(|s| s.id == p.id) {
            if old
                .as_ref()
                .and_then(|v| v.parts.iter().find(|prior| prior.id == p.id))
                .is_some_and(|prior| prior.body == segment.text)
            {
                segment.text.clone_from(&p.body);
            }
        } else {
            // 保留人工校对时明确移除的原文。
            if old.as_ref().is_some_and(|v| {
                v.parts
                    .iter()
                    .any(|prior| prior.id == p.id && !prior.body.is_empty())
            }) {
                continue;
            }
            let pos = segments
                .iter()
                .position(|s| {
                    job.parts
                        .iter()
                        .find(|part| part.id == s.id)
                        .is_some_and(|part| part.start_frame > p.start_frame)
                })
                .unwrap_or(segments.len());
            segments.insert(
                pos,
                Segment {
                    id: p.id.clone(),
                    speaker: "未知".into(),
                    source: "transcription".into(),
                    text: p.body.clone(),
                },
            );
        }
    }
    save_version(conn, job, segments, false)?;
    Ok(())
}

fn voice_name(id: &str) -> Result<OsString> {
    uuid::Uuid::parse_str(id).map_err(|_| AppError::invalid("临时录音标识无效。"))?;
    Ok(format!("{id}.wav").into())
}
fn voice_dir(dir: &Path, create: bool) -> std::io::Result<SafeDir> {
    let root = SafeDir::open_root(dir)?;
    if create {
        match fs::create_dir(dir.join("voice-temp")) {
            Ok(()) => {}
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {}
            Err(e) => return Err(e),
        }
    }
    match root.open_child(std::ffi::OsStr::new("voice-temp"))? {
        Entry::Directory(d) => Ok(d),
        _ => Err(std::io::ErrorKind::InvalidInput.into()),
    }
}
pub(super) fn checkpoint_recovered(conn: &Connection, job: &mut Job) -> Result<()> {
    match checkpoint(conn, job) {
        Err(e) if e.code == "VERSION_CONFLICT" => {
            job.error = Some(e.message);
            Ok(())
        }
        Err(e) if e.code == "INPUT_INVALID" => {
            job.error = Some("完整初稿超过可编辑长度。已收原文保留在各区段与模型任务中。".into());
            Ok(())
        }
        result => result,
    }
}
pub(super) fn create_temp(store: &Store, id: &str) -> Result<File> {
    Ok(voice_dir(&store.dir(), true)?.create_file(&voice_name(id)?)?)
}
pub(super) fn open_temp(store: &Store, id: &str) -> Result<Option<File>> {
    open_temp_in(&store.dir(), id)
}
fn open_temp_in(dir: &Path, id: &str) -> Result<Option<File>> {
    let name = voice_name(id)?;
    match voice_dir(dir, false).and_then(|d| d.open_child(&name)) {
        Ok(Entry::File(f)) => Ok(Some(f)),
        Ok(_) => Err(AppError::invalid("临时录音不是普通文件。")),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e.into()),
    }
}

// 首次封存读库失败时，采样可能已经落盘而标志尚未写入。复制和验收使用同一规则。
fn retry_file(dir: &Path, job: &Job) -> Result<Option<File>> {
    if job.kind != "voice"
        || matches!(
            job.status.as_str(),
            "sent" | "discarded" | "cleanup_pending"
        )
    {
        return Ok(None);
    }
    let file = open_temp_in(dir, &job.id)?;
    if job.has_temporary_file && file.is_none() {
        return Err(AppError::invalid("升级所需的临时录音缺失。"));
    }
    Ok(file)
}

pub(crate) fn voice_hashes(
    conn: &Connection,
    dir: &Path,
) -> Result<std::collections::BTreeMap<String, String>> {
    let mut hashes = std::collections::BTreeMap::new();
    for job in list::<Job>(conn, "audio_jobs")? {
        if let Some(mut file) = retry_file(dir, &job)? {
            // 两份摘要相等并不能证明封存的录音仍可转写。
            let actual = media::decode_file(file.try_clone()?, "wav", |_, _, _| Ok(()))?;
            if actual.incomplete.is_some()
                || job.media.as_ref().is_some_and(|expected| {
                    actual.frames != expected.frames
                        || actual.sample_rate != expected.sample_rate
                        || actual.channels != expected.channels
                })
            {
                return Err(AppError::invalid(
                    "临时录音与封存记录不符，请先核对或清理。",
                ));
            }
            file.rewind()?;
            let (_, hash) = media::copy_and_hash(file, std::io::sink())?;
            hashes.insert(job.id, hash);
        }
    }
    Ok(hashes)
}

#[cfg(feature = "desktop")]
pub(crate) fn check_unsealed(
    old: &Path,
    next: &Path,
    expected: &mut std::collections::BTreeMap<String, String>,
) -> Result<()> {
    let conn = crate::backup::validate_database(&old.join("data.sqlite"))?;
    for job in list::<Job>(&conn, "audio_jobs")? {
        if job.kind == "voice"
            && job.status == "recording"
            && !job.has_temporary_file
            && job.media.is_none()
            && !expected.contains_key(&job.id)
            && let Some(copy) = open_temp_in(next, &job.id)?
        {
            let original = open_temp_in(old, &job.id)?
                .ok_or_else(|| AppError::invalid("升级前的未封存录音缺失。"))?;
            let (_, hash) = media::copy_and_hash(original, std::io::sink())?;
            if media::copy_and_hash(copy, std::io::sink())?.1 == hash {
                expected.insert(job.id, hash);
            }
        }
    }
    Ok(())
}

fn voice_copies(root: &Path, namespace: &str, name: &std::ffi::OsStr) -> Result<Vec<PathBuf>> {
    let mut copies = Vec::new();
    for entry in fs::read_dir(root.join("datasets"))? {
        let entry = entry?;
        let dir = entry.path();
        let id = entry.file_name().to_string_lossy().into_owned();
        if uuid::Uuid::parse_str(&id).is_ok()
            && entry.file_type()?.is_dir()
            && dir.join("voice-temp").join(name).try_exists()?
            && crate::store::credential_namespace(&dir, &id)? == namespace
        {
            copies.push(dir);
        }
    }
    Ok(copies)
}

pub(super) fn remove_temp(store: &Store, job: &mut Job) -> Result<()> {
    if job.kind != "voice" {
        return Err(AppError::invalid("只能删除本次临时录音。"));
    }
    let name = voice_name(&job.id)?;
    let remove = |dir: &Path| match voice_dir(dir, false).and_then(|d| d.remove_file(&name)) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        result => result,
    };
    // 同机升级和回退都可能留下同一任务的副本。先清非活动副本，失败时当前录音仍可重试。
    let active = store.dir();
    for dir in voice_copies(&store.root, &store.credential_namespace, &name)? {
        if dir != active {
            remove(&dir)?;
        }
    }
    remove(&active)?;
    job.has_temporary_file = false;
    Ok(())
}
pub(super) fn voice_turn(
    conn: &Connection,
    session_id: &str,
    turn_id: &str,
) -> Result<InterviewSession> {
    let session: InterviewSession = get(conn, "interview_sessions", session_id)?;
    if session.status != "waiting_answer"
        || session.finished
        || !session
            .turns
            .last()
            .is_some_and(|t| t.id == turn_id && !t.closed && t.answer.is_none())
    {
        return Err(AppError::new(
            "STALE_TASK",
            "面试题已切换；原录音不会插入当前回答。",
        ));
    }
    Ok(session)
}
pub(super) fn insert_voice(
    store: &mut Store,
    job_id: &str,
    ids: &[String],
    revision: u64,
    base: &str,
    start: usize,
    end: usize,
    preview: &str,
) -> Result<serde_json::Value> {
    let tx = store.conn.transaction()?;
    let mut job: Job = get(&tx, "audio_jobs", job_id)?;
    if job.kind != "voice" || job.status == "discarded" || ids.is_empty() {
        return Err(AppError::invalid("没有可插入的语音文字。"));
    }
    let session_id = job.link.session_id.clone().ok_or_else(super::bad_state)?;
    let parts: Vec<_> = job
        .parts
        .iter()
        .filter(|p| ids.contains(&p.id) && !p.body.trim().is_empty())
        .collect();
    if parts.len() != ids.len() || !parts.iter().map(|p| &p.id).eq(ids) {
        return Err(AppError::invalid("所选分段不属于本次录音。"));
    }
    if parts.iter().all(|p| job.inserted_part(&p.id)) {
        return crate::interview::view(&tx, &session_id);
    }
    let mut session = voice_turn(
        &tx,
        &session_id,
        job.turn_id.as_deref().ok_or_else(super::bad_state)?,
    )?;
    let text_to_insert = parts
        .iter()
        .map(|p| p.body.as_str())
        .collect::<Vec<_>>()
        .join("\n");
    if session.revision != revision
        || session.draft != base
        || text_to_insert != preview
        || parts.iter().any(|p| job.inserted_part(&p.id))
    {
        return Err(AppError::new(
            "VERSION_CONFLICT",
            "草稿或转写分段已变化，请核对后重新插入。",
        ));
    }
    let mut utf16: Vec<u16> = base.encode_utf16().collect();
    if start > end || end > utf16.len() {
        return Err(AppError::invalid("请重新选择草稿插入位置。"));
    }
    utf16.splice(start..end, text_to_insert.encode_utf16());
    session.draft =
        String::from_utf16(&utf16).map_err(|_| AppError::invalid("请将光标放在完整字符之间。"))?;
    text(&session.draft, "当前回答", false, 50_000)?;
    crate::interview::save(&tx, &mut session)?;
    for part in job.parts.iter_mut().filter(|part| ids.contains(&part.id)) {
        part.prior_inserted_hash = None;
    }
    job.inserted_part_ids
        .get_or_insert_with(Vec::new)
        .extend_from_slice(ids);
    job.inserted = true;
    job.save(&tx)?;
    tx.commit()?;
    crate::interview::view(&store.conn, &session_id)
}
pub(crate) fn require_voice_decision(
    conn: &Connection,
    session: &InterviewSession,
    sending: bool,
) -> Result<()> {
    if let Some(turn) = session
        .turns
        .last()
        .filter(|turn| !turn.closed && turn.answer.is_none())
        && rows_for_turn(conn, &session.id, &turn.id)?
            .iter()
            .any(|j| j.needs_voice_decision(sending))
    {
        return Err(AppError::new(
            "VOICE_PENDING",
            "本题还有录音。请先转写并插入回答，或在语音输入中明确丢弃，再发送或结束。",
        ));
    }
    Ok(())
}
pub(super) fn rows_for_turn(conn: &Connection, session: &str, turn: &str) -> Result<Vec<Job>> {
    let mut stmt = conn.prepare("SELECT data FROM audio_jobs WHERE json_extract(data,'$.kind')='voice' AND json_extract(data,'$.link.sessionId')=?1 AND json_extract(data,'$.turnId')=?2 AND json_extract(data,'$.status') NOT IN ('sent','discarded') ORDER BY rowid")?;
    let rows = stmt.query_map(params![session, turn], |r| r.get::<_, String>(0))?;
    rows.map(|r| Ok(serde_json::from_str(&r?)?)).collect()
}
pub fn reconcile_sent(
    store: &Store,
    session_id: &str,
    turn_id: &str,
    answer_id: &str,
) -> Result<()> {
    let session: InterviewSession = get(&store.conn, "interview_sessions", session_id)?;
    if !session.turns.iter().any(|t| {
        t.id == turn_id
            && t.answer
                .as_ref()
                .is_some_and(|a| a.id == answer_id && a.disposition == "answer")
    }) {
        return Err(AppError::invalid("缺少已保存的回答回执。"));
    }
    let mut error = None;
    for mut job in list::<Job>(&store.conn, "audio_jobs")? {
        if job.kind == "voice"
            && job.inserted
            && !matches!(job.status.as_str(), "sent" | "discarded")
            && job.link.session_id.as_deref() == Some(session_id)
            && job.turn_id.as_deref() == Some(turn_id)
        {
            if let Err(e) = clean_for_answer(store, &mut job, answer_id) {
                error = Some(e);
            }
        }
    }
    error.map_or(Ok(()), Err)
}
fn saved_answer(conn: &Connection, job: &Job) -> Result<Option<String>> {
    if !job.inserted || matches!(job.status.as_str(), "sent" | "discarded") {
        return Ok(None);
    }
    let (Some(session_id), Some(turn_id)) = (&job.link.session_id, &job.turn_id) else {
        return Ok(None);
    };
    let session: InterviewSession = get(conn, "interview_sessions", session_id)?;
    Ok(session
        .turns
        .into_iter()
        .find(|t| &t.id == turn_id)
        .and_then(|t| t.answer)
        .filter(|a| a.disposition == "answer")
        .map(|a| a.id))
}

fn mark_cleanup(conn: &Connection, job: &mut Job) -> Result<()> {
    job.status = "cleanup_pending".into();
    job.has_temporary_file = true;
    job.error = Some("回答已保存。临时录音待清理，可在副本管理中重试。".into());
    job.save(conn)
}

// 回答保存和清理登记之间可能中断。先补齐登记，再固定回退所需的录音清单。
#[cfg(feature = "desktop")]
pub(crate) fn prepare_cleanup(conn: &Connection, restore: Option<(&Path, &str)>) -> Result<()> {
    for mut job in list::<Job>(conn, "audio_jobs")? {
        if job.kind != "voice" || job.status == "cleanup_pending" {
            continue;
        }
        if let Some(answer) = saved_answer(conn, &job)? {
            job.answer_id = Some(answer);
            mark_cleanup(conn, &mut job)?;
        } else if let Some((root, namespace)) = restore
            && job.status == "sent"
            && job.answer_id.is_some()
            && !voice_copies(root, namespace, &voice_name(&job.id)?)?.is_empty()
        {
            // 包括没有单独清理清单的旧版备份。只接续本机同一工作区的已发录音。
            mark_cleanup(conn, &mut job)?;
        }
    }
    Ok(())
}

#[cfg(feature = "desktop")]
pub(crate) fn retry_cleanup(store: &Store) -> Result<()> {
    for mut job in list::<Job>(&store.conn, "audio_jobs")? {
        retry_pending(store, &mut job);
    }
    Ok(())
}

fn retry_pending(store: &Store, job: &mut Job) -> bool {
    if job.kind != "voice" || job.status != "cleanup_pending" {
        return false;
    }
    if let Some(answer) = job.answer_id.clone()
        && let Err(error) = clean_for_answer(store, job, &answer)
    {
        store.log(&error.code);
    }
    true
}

fn clean_for_answer(store: &Store, job: &mut Job, answer_id: &str) -> Result<()> {
    job.answer_id = Some(answer_id.into());
    if job.has_temporary_file {
        if job.status != "cleanup_pending" {
            mark_cleanup(&store.conn, job)?;
        }
        remove_temp(store, job)?;
    }
    job.status = "sent".into();
    job.error = None;
    job.save(&store.conn)
}
pub fn asset_in_use(conn: &Connection, asset: &str) -> Result<bool> {
    Ok(conn.query_row("SELECT EXISTS(SELECT 1 FROM audio_jobs WHERE asset_id=?1 AND json_extract(data,'$.status')='running')",
        [asset],|r|r.get(0))?)
}

pub(super) fn coverage_status(job: &Job) -> &'static str {
    if job
        .parts
        .iter()
        .any(|p| !matches!(p.status.as_str(), "silent" | "completed"))
        || job.media.as_ref().is_some_and(|m| m.incomplete.is_some())
    {
        "partial"
    } else {
        "completed"
    }
}

pub(super) fn recover_review(conn: &Connection, job: &mut Job, startup: bool) -> Result<bool> {
    let Some(context) = &job.review_context else {
        return Ok(false);
    };
    let raw: Option<String> = conn.query_row("SELECT data FROM tasks WHERE json_extract(data,'$.contextId')=?1 ORDER BY rowid DESC LIMIT 1",[context],|r|r.get(0)).optional()?;
    let Some(raw) = raw else { return Ok(false) };
    let task: ModelTask = serde_json::from_str(&raw)?;
    if !startup && task.status == "running" {
        return Err(AppError::new("TASK_BUSY", "仍在等待已发送的复盘回执。"));
    }
    if task.status != "completed" {
        return Ok(false);
    }
    let Some(reference) = task
        .versions
        .iter()
        .find(|v| v.kind == "transcript_version")
    else {
        return Ok(false);
    };
    let t: Transcript = get(conn, "transcript_versions", &reference.id)?;
    match publish_review(conn, &job.id, &t, &task) {
        Ok(()) => {
            job.status = coverage_status(job).into();
            job.error = None;
        }
        Err(e) if e.code == "WRITE_FAILED" => return Err(e),
        Err(e) => {
            job.status = "failed".into();
            job.error = Some(e.message);
        }
    }
    Ok(true)
}
fn interrupt(conn: &Connection, job: &mut Job) -> Result<()> {
    // 旧库只记了整次回填，先固定当时已有的正文，再从任务回执恢复其余分段。
    if job.kind == "voice" && job.inserted && job.inserted_part_ids.is_none() {
        job.inserted_part_ids = Some(
            job.parts
                .iter()
                .filter(|p| !p.body.trim().is_empty())
                .map(|p| p.id.clone())
                .collect(),
        );
    }
    if job.status == "reviewing" {
        recover_review(conn, job, true)?;
        job.review_context = None;
    }
    if matches!(job.status.as_str(), "running" | "recording" | "reviewing") {
        job.status = "interrupted".into();
        job.error = Some("上次操作中断；已收到的文字保留。".into());
    }
    recover_parts(conn, job, true)?;
    recover_unbound_asr(conn, job)?;
    Ok(())
}

// 旧版可能在分段关联写入前就收到了回执。只有整份音频仅有一个有声段时能据此确定归属。
fn recover_unbound_asr(conn: &Connection, job: &mut Job) -> Result<()> {
    if !matches!(job.status.as_str(), "failed" | "interrupted")
        || !job
            .parts
            .iter()
            .any(|p| matches!(p.status.as_str(), "pending" | "failed" | "interrupted"))
    {
        return Ok(());
    }
    let prefix = format!("audio:{}:", job.id);
    let tasks: Vec<ModelTask> = super::rows_for(
        conn,
        "SELECT data FROM tasks WHERE json_extract(data,'$.contextId') GLOB ?1 AND json_extract(data,'$.status')='completed' AND json_extract(data,'$.purpose')='asr'",
        &format!("{prefix}*"),
    )?;
    let mut unbound = vec![];
    for task in tasks {
        if !task
            .context_id
            .strip_prefix(&prefix)
            .is_some_and(|id| uuid::Uuid::parse_str(id).is_ok())
            || task.input.asset_id != job.asset_id
            || !task
                .versions
                .iter()
                .any(|v| v.kind == "audio_job" && v.id == job.id)
            || validate_asr_body(&task).is_err()
            || job
                .parts
                .iter()
                .any(|p| p.task_id.as_ref() == Some(&task.id))
        {
            continue;
        }
        let referenced = conn.query_row("SELECT EXISTS(SELECT 1 FROM transcript_versions v, json_each(v.data,'$.parts') p WHERE v.job_id=?1 AND json_extract(p.value,'$.taskId')=?2)", params![job.id, task.id], |r| r.get::<_, bool>(0))?;
        if !referenced {
            unbound.push(task);
        }
    }
    if unbound.is_empty() {
        return Ok(());
    }
    if let [task] = unbound.as_slice()
        && job.parts.iter().filter(|p| p.status != "silent").count() == 1
        && let Some(part) = job.parts.iter_mut().find(|p| p.status != "silent")
        && match &part.task_id {
            None => true,
            Some(prior) => {
                let previous = conn.query_row(
                    "SELECT old.data
                     FROM tasks old JOIN tasks later ON later.id=?2 WHERE old.id=?1 AND old.rowid<later.rowid",
                    params![prior, task.id],
                    |r| r.get::<_, String>(0),
                ).optional()?;
                let previous: Option<ModelTask> =
                    previous.as_deref().map(serde_json::from_str).transpose()?;
                previous.is_some_and(|prior| {
                    matches!(
                        prior.status.as_str(),
                        "failed" | "cancelled" | "interrupted"
                    ) || (prior.status == "completed" && validate_asr_body(&prior).is_err())
                })
            }
        }
    {
        part.accept(task, &mut job.inserted_part_ids);
        job.status = if job.media.as_ref().is_some_and(|m| m.incomplete.is_some()) {
            "partial"
        } else {
            "completed"
        }
        .into();
        job.error = None;
        checkpoint_recovered(conn, job)?;
    } else {
        job.error = Some(format!(
            "旧版有 {} 份识别回执无法确定所属区段。请先在模型任务中查看原文，再决定是否重新发送音频。",
            unbound.len()
        ));
    }
    Ok(())
}

pub(super) fn recover_parts(conn: &Connection, job: &mut Job, startup: bool) -> Result<bool> {
    let mut recovered = false;
    for part in &mut job.parts {
        if part.status == "running" {
            part.status = "interrupted".into();
            if let Some(id) = &part.task_id {
                let task: ModelTask = get(conn, "tasks", id)?;
                if !startup && task.status == "running" {
                    return Err(AppError::new("TASK_BUSY", "仍在等待已发送区段的回执。"));
                }
                part.accept(&task, &mut job.inserted_part_ids);
                if part.status == "running" {
                    part.status = "interrupted".into();
                }
            }
            recovered = true;
        }
    }
    if recovered {
        checkpoint_recovered(conn, job)?;
    }
    Ok(recovered)
}
pub fn sanitize_after_restore(conn: &Connection) -> Result<()> {
    restore_jobs(conn, None)
}
pub(crate) fn restore_jobs(conn: &Connection, local: Option<(&Store, &Path)>) -> Result<()> {
    for mut job in list::<Job>(conn, "audio_jobs")? {
        interrupt(conn, &mut job)?;
        // 仅同机升级从原库复制未完成的录音。普通备份和外部恢复均不带临时文件。
        if job.kind == "voice"
            && let Some((store, target)) = local
        {
            let original = get::<Job>(&store.conn, "audio_jobs", &job.id)?;
            if original.status == "cleanup_pending" {
                // 普通导出已将这条记录改为 sent。同机升级只需接续清理，不复制已发送录音。
                job.status = original.status;
                job.has_temporary_file = true;
                job.error = original.error;
            } else if let Some(mut source) = retry_file(&store.dir(), &original)? {
                let mut file = voice_dir(target, true)?.create_file(&voice_name(&job.id)?)?;
                std::io::copy(&mut source, &mut file)?;
                file.sync_all()?;
                job.has_temporary_file = true;
                job.error = original.error;
            }
        } else if job.kind == "voice" && job.has_temporary_file {
            job.has_temporary_file = false;
            if job.status == "cleanup_pending" {
                job.status = "sent".into();
            }
            job.error = Some("普通备份不含临时录音。已存文字仍可查看。".into());
        }
        conn.execute(
            "UPDATE audio_jobs SET data=?2 WHERE id=?1",
            params![job.id, encode(&job)?],
        )?;
    }
    Ok(())
}
pub fn recover_local(store: &Store) -> Result<()> {
    for mut job in list::<Job>(&store.conn, "audio_jobs")? {
        let before = encode(&job)?;
        // 恢复出的稿本和任务的当前版本一起落库，临时录音的文件清理在提交后进行。
        let tx = store.conn.unchecked_transaction()?;
        interrupt(&tx, &mut job)?;
        if encode(&job)? != before {
            job.save(&tx)?;
        }
        tx.commit()?;
        if job.kind == "voice" && !retry_pending(store, &mut job) {
            let before = encode(&job)?;
            let file = match open_temp(store, &job.id) {
                Ok(f) => f,
                Err(e) => {
                    store.log(&e.code);
                    job.error = Some("暂时无法读取录音，已保存的文字仍可使用。".into());
                    job.save(&store.conn)?;
                    continue;
                }
            };
            job.has_temporary_file = file.is_some();
            if let Some(f) = file
                && job.media.is_none()
            {
                let mut recovered = vec![];
                if let Ok(media) = media::decode_file(f, "wav", |start, _, s| {
                    recovered.push((start, s.len() as u64, s.iter().all(|&x| x == 0)));
                    Ok(())
                }) {
                    job.parts = recovered
                        .into_iter()
                        .map(|(start, frames, silent)| Part {
                            id: id(),
                            start_frame: start,
                            frames,
                            status: if silent { "silent" } else { "pending" }.into(),
                            task_id: None,
                            body: String::new(),
                            prior_inserted_hash: None,
                            error: None,
                        })
                        .collect();
                    job.media = Some(media);
                }
            }
            if let Some(answer) = saved_answer(&store.conn, &job)? {
                // 旧宿主可能把已发录音列为回退必需文件。新版确认后再清理。
                #[cfg(feature = "desktop")]
                if job.has_temporary_file && crate::updates::needed_for_rollback(store, &job.id)? {
                    job.answer_id = Some(answer);
                    mark_cleanup(&store.conn, &mut job)?;
                    continue;
                }
                if let Err(error) = clean_for_answer(store, &mut job, &answer) {
                    store.log(&error.code);
                }
                continue;
            }
            if encode(&job)? != before {
                job.save(&store.conn)?;
            }
        }
    }
    Ok(())
}

pub fn validate_database(conn: &Connection) -> Result<()> {
    let invalid = || AppError::invalid("音频历史版本、区段或引用归属不一致。");
    let mut receipt_owners = HashMap::new();
    for (table, key, field) in [
        ("audio_jobs", "asset_id", "assetId"),
        ("transcript_versions", "job_id", "jobId"),
        (
            "audio_reviews",
            "transcript_version_id",
            "transcriptVersionId",
        ),
    ] {
        let bad:bool=conn.query_row(&format!("SELECT EXISTS(SELECT 1 FROM {table} WHERE id IS NOT json_extract(data,'$.id') OR {key} IS NOT json_extract(data,'$.{field}'))"),[],|r|r.get(0))?;
        if bad {
            return Err(invalid());
        }
    }
    for job in list::<Job>(conn, "audio_jobs")? {
        uuid::Uuid::parse_str(&job.id).map_err(|_| invalid())?;
        text(&job.title, "稿件名称", true, 255)?;
        timestamp(&job.created_at)?;
        if job.review_context.as_ref().is_some_and(|c| {
            job.status != "reviewing"
                || !c
                    .strip_prefix(&format!("audio:{}:", job.id))
                    .is_some_and(|id| uuid::Uuid::parse_str(id).is_ok())
        }) {
            return Err(invalid());
        }
        if job.revision == 0
            || !matches!(
                job.status.as_str(),
                "ready"
                    | "running"
                    | "reviewing"
                    | "recording"
                    | "cancelled"
                    | "failed"
                    | "interrupted"
                    | "completed"
                    | "partial"
                    | "sent"
                    | "discarded"
                    | "cleanup_pending"
            )
            || !matches!(job.kind.as_str(), "file" | "voice" | "manual")
            || (job.kind == "file") != job.asset_id.is_some()
            || (job.kind == "voice") != job.turn_id.is_some()
            || (job.kind != "voice"
                && (job.inserted || job.has_temporary_file || job.answer_id.is_some()))
            || (job.kind == "manual" && (!job.parts.is_empty() || job.media.is_some()))
            || (job.kind == "file" && job.media.is_none())
            || job.waveform.len() > super::WAVEFORM_BARS
            || (job.kind != "file" && !job.waveform.is_empty())
            || (job.status == "sent" && job.answer_id.is_none())
        {
            return Err(invalid());
        }
        if let Some(inserted) = &job.inserted_part_ids {
            let mut seen = HashSet::new();
            if job.kind != "voice"
                || (!job.inserted && !inserted.is_empty())
                || !inserted.iter().all(|id| {
                    seen.insert(id)
                        && job
                            .parts
                            .iter()
                            .any(|p| &p.id == id && !p.body.trim().is_empty())
                })
            {
                return Err(invalid());
            }
        }
        job.link.validate(conn)?;
        if let Some(asset) = &job.asset_id
            && get::<FileAsset>(conn, "assets", asset)?.kind != AssetKind::Audio
        {
            return Err(invalid());
        }
        if job.current_transcript_version_id != latest_version_id(conn, &job.id)? {
            return Err(invalid());
        }
        if let Some(turn) = &job.turn_id {
            let session: InterviewSession = get(
                conn,
                "interview_sessions",
                job.link.session_id.as_deref().ok_or_else(invalid)?,
            )?;
            let bound = session
                .turns
                .iter()
                .find(|t| &t.id == turn)
                .ok_or_else(invalid)?;
            if let Some(id) = &job.answer_id
                && !bound
                    .answer
                    .as_ref()
                    .is_some_and(|a| &a.id == id && a.disposition == "answer")
            {
                return Err(invalid());
            }
        }
        let mut next = 0;
        let mut ids = HashSet::new();
        for p in &job.parts {
            if !ids.insert(&p.id)
                || p.frames == 0
                || p.start_frame != next
                || uuid::Uuid::parse_str(&p.id).is_err()
                || !matches!(
                    p.status.as_str(),
                    "pending"
                        | "silent"
                        | "running"
                        | "completed"
                        | "failed"
                        | "cancelled"
                        | "interrupted"
                )
            {
                return Err(invalid());
            }
            next = next.checked_add(p.frames).ok_or_else(invalid)?;
            p.validate_receipt(conn, &job, &mut receipt_owners)?;
        }
        if let Some(m) = &job.media {
            if next != m.frames
                || !matches!(m.sample_rate, 16000 | 44100 | 48000)
                || !(1..=2).contains(&m.channels)
                || !matches!(m.extension.as_str(), "mp3" | "wav" | "m4a")
                || m.frames == 0
                || m.frames > u64::from(m.sample_rate) * media::MAX_SECONDS
            {
                return Err(invalid());
            }
        } else if !job.parts.is_empty() {
            return Err(invalid());
        }
    }
    let versions = list::<Transcript>(conn, "transcript_versions")?;
    let mut latest = std::collections::HashMap::new();
    for t in &versions {
        uuid::Uuid::parse_str(&t.id).map_err(|_| invalid())?;
        timestamp(&t.created_at)?;
        let job: Job = get(conn, "audio_jobs", &t.job_id)?;
        let prior = latest.insert(&t.job_id, t);
        if prior.map(|p| &p.id) != t.parent_id.as_ref()
            && !(job.kind == "file" && prior.is_some_and(|p| t.same_asr_checkpoint(p)))
        {
            return Err(invalid());
        }
        if job.parts.len() != t.parts.len()
            || !t.parts.iter().zip(&job.parts).all(|(old, now)| {
                old.id == now.id && old.start_frame == now.start_frame && old.frames == now.frames
            })
        {
            return Err(invalid());
        }
        for old in &t.parts {
            old.validate_receipt(conn, &job, &mut receipt_owners)?;
        }
        t.link.validate(conn)?;
        validate_segments(&t.segments)?;
    }
    for r in list::<Review>(conn, "audio_reviews")? {
        let v: String = conn.query_row(
            "SELECT transcript_version_id FROM audio_reviews WHERE id=?1",
            [&r.id],
            |row| row.get(0),
        )?;
        let t: Transcript = get(conn, "transcript_versions", &v)?;
        let task: ModelTask = get(conn, "tasks", &r.task_id)?;
        if v != r.transcript_version_id
            || t.corrected != r.corrected
            || task.purpose != Purpose::Chat
            || task.status != "completed"
            || review_points(&task.content, &t)? != r.points
            || !task
                .versions
                .iter()
                .any(|x| x.kind == "transcript_version" && x.id == v)
        {
            return Err(invalid());
        }
    }
    Ok(())
}
