use super::media::{self, Media};
use crate::safe_fs::{Entry, SafeDir};
use crate::{
    domain::*,
    interview::InterviewSession,
    s4::BusinessLink,
    store::{Store, bump, encode, get, list},
};
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};
use std::{
    collections::HashSet,
    ffi::OsString,
    fs::{self, File},
};

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Part {
    pub id: String,
    pub start_frame: u64,
    pub frames: u64,
    pub status: String,
    pub task_id: Option<String>,
    pub body: String,
    pub error: Option<String>,
}
impl Part {
    pub(super) fn accept(&mut self, task: &ModelTask) {
        self.task_id = Some(task.id.clone());
        self.status = task.status.clone();
        self.error = task.error.as_ref().map(|e| e.message.clone());
        if task.content.len() > 50_000 || task.content.contains('\0') {
            self.status = "failed".into();
            self.error = Some("该片回复超长或包含无效字符；完整回复保留在模型任务中。".into());
        } else if !task.content.trim().is_empty() {
            self.body.clone_from(&task.content);
        } else if task.status == "completed" {
            self.status = "failed".into();
            self.error = Some("服务未返回可辨文字。".into());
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
    pub current_transcript_version_id: Option<String>,
    pub review_context: Option<String>,
    pub coverage_note: String,
    pub inserted: bool,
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
            current_transcript_version_id: None,
            review_context: None,
            coverage_note: media::UNKNOWN_COVERAGE.into(),
            inserted: false,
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
    let invalid = || {
        AppError::new(
            "REVIEW_EVIDENCE",
            "复盘中的来源、引文或格式无法核对，已保留服务返回的任务记录。",
        )
    };
    let value = raw.trim();
    let value = value
        .strip_prefix("```json")
        .and_then(|s| s.strip_suffix("```"))
        .unwrap_or(value);
    let points = serde_json::from_str::<ReviewReply>(value)
        .map_err(|_| invalid())?
        .points;
    if points.is_empty() || points.len() > 80 {
        return Err(invalid());
    }
    for p in &points {
        let segment = t
            .segments
            .iter()
            .find(|s| s.id == p.segment_id)
            .ok_or_else(invalid)?;
        if p.text.trim().is_empty()
            || p.text.len() > 12_000
            || p.quote.trim().is_empty()
            || !segment.text.contains(&p.quote)
        {
            return Err(invalid());
        }
        match p.kind.as_str() {
            "ai_inference" | "practice" => {}
            "recruiter_feedback"
                if segment.source == "recruiter_feedback"
                    && segment.speaker.trim() != "未知"
                    && p.text == p.quote => {}
            _ => return Err(invalid()),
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
fn voice_dir(store: &Store, create: bool) -> std::io::Result<SafeDir> {
    let root = SafeDir::open_root(&store.dir())?;
    if create {
        match fs::create_dir(store.dir().join("voice-temp")) {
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
    Ok(voice_dir(store, true)?.create_file(&voice_name(id)?)?)
}
pub(super) fn open_temp(store: &Store, id: &str) -> Result<Option<File>> {
    let name = voice_name(id)?;
    match voice_dir(store, false).and_then(|d| d.open_child(&name)) {
        Ok(Entry::File(f)) => Ok(Some(f)),
        Ok(_) => Err(AppError::invalid("临时录音不是普通文件。")),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e.into()),
    }
}

pub(super) fn remove_temp(store: &Store, job: &mut Job) -> Result<()> {
    if job.kind != "voice" {
        return Err(AppError::invalid("只能删除本次临时录音。"));
    }
    let name = voice_name(&job.id)?;
    match voice_dir(store, false).and_then(|d| d.remove_file(&name)) {
        Ok(()) => {}
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
        Err(e) => return Err(e.into()),
    }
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
            && job.has_temporary_file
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
fn clean_for_answer(store: &Store, job: &mut Job, answer_id: &str) -> Result<()> {
    job.answer_id = Some(answer_id.into());
    job.status = "cleanup_pending".into();
    job.error = Some("回答已保存。临时录音待清理，可在副本管理中重试。".into());
    job.save(&store.conn)?;
    remove_temp(store, job)?;
    job.status = "sent".into();
    job.error = None;
    job.save(&store.conn)
}
pub fn asset_in_use(conn: &Connection, asset: &str) -> Result<bool> {
    Ok(conn.query_row("SELECT EXISTS(SELECT 1 FROM audio_jobs WHERE asset_id=?1 AND json_extract(data,'$.status')='running')",
        [asset],|r|r.get(0))?)
}

fn interrupt(conn: &Connection, job: &mut Job) -> Result<()> {
    if job.status == "reviewing"
        && let Some(context) = job.review_context.take()
    {
        let raw:Option<String>=conn.query_row("SELECT data FROM tasks WHERE json_extract(data,'$.contextId')=?1 ORDER BY rowid DESC LIMIT 1",[context],|r|r.get(0)).optional()?;
        if let Some(raw) = raw {
            let task: ModelTask = serde_json::from_str(&raw)?;
            if task.status == "completed"
                && let Some(reference) = task
                    .versions
                    .iter()
                    .find(|v| v.kind == "transcript_version")
            {
                let t: Transcript = get(conn, "transcript_versions", &reference.id)?;
                match publish_review(conn, &job.id, &t, &task) {
                    Ok(()) => {
                        job.status = "completed".into();
                        job.error = None;
                    }
                    Err(e) => {
                        job.status = "failed".into();
                        job.error = Some(e.message);
                    }
                }
            }
        }
    }
    if matches!(job.status.as_str(), "running" | "recording" | "reviewing") {
        job.status = "interrupted".into();
        job.error = Some("上次操作中断；已收到的文字保留。".into());
    }
    let mut recovered = false;
    for part in &mut job.parts {
        if part.status == "running" {
            part.status = "interrupted".into();
            if let Some(id) = &part.task_id {
                let task: ModelTask = get(conn, "tasks", id)?;
                part.accept(&task);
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
    Ok(())
}
pub fn sanitize_after_restore(conn: &Connection) -> Result<()> {
    for mut job in list::<Job>(conn, "audio_jobs")? {
        interrupt(conn, &mut job)?;
        if job.kind == "voice" && job.has_temporary_file {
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
        if job.kind == "voice" {
            let before = encode(&job)?;
            if job.status == "cleanup_pending"
                && let Some(answer) = job.answer_id.clone()
            {
                if let Err(error) = clean_for_answer(store, &mut job, &answer) {
                    store.log(&error.code);
                }
                continue;
            }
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
                            error: None,
                        })
                        .collect();
                    job.media = Some(media);
                }
            }
            if job.inserted
                && job.has_temporary_file
                && let (Some(session_id), Some(turn_id)) = (&job.link.session_id, &job.turn_id)
            {
                let session: InterviewSession = get(&store.conn, "interview_sessions", session_id)?;
                if let Some(answer) = session
                    .turns
                    .iter()
                    .find(|t| &t.id == turn_id)
                    .and_then(|t| t.answer.as_ref())
                    && answer.disposition == "answer"
                {
                    if let Err(error) = clean_for_answer(store, &mut job, &answer.id) {
                        store.log(&error.code);
                    }
                    continue;
                }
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
            || (job.status == "sent" && job.answer_id.is_none())
        {
            return Err(invalid());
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
            if let Some(id) = &p.task_id {
                let task: ModelTask = get(conn, "tasks", id)?;
                if task.purpose != Purpose::Asr
                    || task.input.asset_id != job.asset_id
                    || !task
                        .versions
                        .iter()
                        .any(|v| v.kind == "audio_job" && v.id == job.id)
                    || (p.status == "completed"
                        && (task.status != "completed" || task.content != p.body))
                {
                    return Err(invalid());
                }
            } else if matches!(p.status.as_str(), "running" | "completed") {
                return Err(invalid());
            }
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
            if let Some(id) = &old.task_id {
                let task: ModelTask = get(conn, "tasks", id)?;
                if !task
                    .versions
                    .iter()
                    .any(|x| x.kind == "audio_job" && x.id == t.job_id)
                    || task.purpose != Purpose::Asr
                    || (old.status == "completed" && old.body != task.content)
                {
                    return Err(invalid());
                }
            }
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
