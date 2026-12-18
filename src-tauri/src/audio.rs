mod data;
mod media;
#[cfg(test)]
mod tests;
mod worker;

use crate::{
    domain::*,
    model::Runtime,
    s4::BusinessLink,
    source::{check_dataset, prior_operation},
    store::{digest, encode, get, list, put},
};
use data::{Job, Review, Transcript};
pub use data::{
    Segment, asset_in_use, reconcile_sent, recover_local, sanitize_after_restore, validate_database,
};
#[cfg(feature = "desktop")]
pub(crate) use data::{check_unsealed, prepare_cleanup, retry_cleanup};
pub(crate) use data::{require_voice_decision, restore_jobs, voice_hashes};
use rusqlite::{Connection, params};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    collections::HashMap,
    fs::{self, File},
    io::BufWriter,
    path::Path,
    sync::{Arc, Mutex, MutexGuard, Weak},
    time::{Duration, Instant},
};

pub(crate) const MAX_AUDIO_NAME_BYTES: usize = 255;
const WAVEFORM_BARS: usize = 168;

// 将每 50 毫秒的峰值归并成有界的相对音量图，不保留额外的音频副本。
fn waveform(peaks: &[u16]) -> Vec<u8> {
    let count = peaks.len().min(WAVEFORM_BARS);
    let max = u32::from(peaks.iter().copied().max().unwrap_or(0)).max(1);
    (0..count)
        .map(|i| {
            let span = &peaks[i * peaks.len() / count..(i + 1) * peaks.len() / count];
            let peak = span.iter().copied().max().unwrap_or(0);
            (u32::from(peak) * 255 / max) as u8
        })
        .collect()
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "snake_case",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub enum AudioCommand {
    List,
    View {
        job_id: String,
    },
    Version {
        job_id: String,
        version_id: String,
    },
    VoiceList {
        session_id: String,
        turn_id: String,
    },
    Link {
        job_id: String,
        expected_revision: u64,
        operation_id: String,
        link: BusinessLink,
    },
    Manual {
        title: String,
        link: BusinessLink,
        segments: Vec<Segment>,
        operation_id: String,
    },
    Correct {
        job_id: String,
        expected_revision: u64,
        parent_id: Option<String>,
        segments: Vec<Segment>,
        operation_id: String,
    },
    Start {
        job_id: String,
        expected_revision: u64,
        operation_id: String,
        provider_version: String,
        part_ids: Vec<String>,
    },
    Review {
        job_id: String,
        expected_revision: u64,
        operation_id: String,
        provider_version: String,
        transcript_version_id: String,
    },
    Stop {
        job_id: String,
    },
    BeginVoice {
        session_id: String,
        turn_id: String,
    },
    VoiceChunk {
        job_id: String,
        sequence: u32,
        sample_rate: u32,
        samples: Vec<i16>,
    },
    SealVoice {
        job_id: String,
    },
    AttachVoice {
        job_id: String,
    },
    ConfirmVoice {
        job_id: String,
        part_ids: Vec<String>,
        expected_revision: u64,
        base_draft: String,
        start: usize,
        end: usize,
        preview: String,
    },
    CancelVoice {
        job_id: String,
    },
    CleanVoice {
        job_id: String,
        confirmed: bool,
    },
}

struct Capture {
    dataset: String,
    job: String,
    opened: Instant,
    sequence: u32,
    rate: u32,
    frames: u64,
    writer: Option<hound::WavWriter<BufWriter<File>>>,
}
#[derive(Clone)]
struct Run {
    generation: String,
    dataset: String,
    runtime: Weak<Runtime>,
    finished: Option<Result<()>>,
}
#[derive(Default)]
struct Active {
    capture: Option<Capture>,
    runs: HashMap<String, Run>,
}
impl Active {
    fn take_capture(&mut self, dataset: &str, job: &str) -> Option<Capture> {
        let current = self.capture.as_ref()?;
        if current.dataset != dataset || current.job != job {
            return None;
        }
        self.capture.take()
    }
}
#[derive(Default, Clone)]
pub struct AudioHost {
    active: Arc<Mutex<Active>>,
    #[cfg(test)]
    boundary: Option<Arc<dyn Fn(tests::Boundary) + Send + Sync>>,
}

fn bad_state() -> AppError {
    AppError::new("AUDIO_STATE", "音频作业状态异常，请重新打开应用。")
}
fn stopped() -> AppError {
    AppError::new("CANCELLED", "音频任务已停止，已有文字已保留。")
}
fn view(conn: &Connection, id: &str) -> Result<Value> {
    let job: Job = get(conn, "audio_jobs", id)?;
    let current = job
        .current_transcript_version_id
        .as_deref()
        .map(|version| read_version(conn, id, version))
        .transpose()?;
    let versions: Vec<Value> = rows_for(
        conn,
        "SELECT json_object('id',id) FROM transcript_versions WHERE job_id=?1 ORDER BY rowid",
        id,
    )?;
    let reviews: Vec<Review> = rows_for(
        conn,
        "SELECT r.data FROM audio_reviews r JOIN transcript_versions t ON r.transcript_version_id=t.id WHERE t.job_id=?1 ORDER BY r.rowid",
        id,
    )?;
    Ok(json!({"job":job,"current":current,"versions":versions,"reviews":reviews}))
}
fn read_version(conn: &Connection, job_id: &str, version_id: &str) -> Result<Transcript> {
    let version: Transcript = get(conn, "transcript_versions", version_id)?;
    if version.job_id != job_id {
        return Err(AppError::invalid("该版本不属于所选稿件。"));
    }
    Ok(version)
}
fn rows_for<T: serde::de::DeserializeOwned>(
    conn: &Connection,
    sql: &str,
    id: &str,
) -> Result<Vec<T>> {
    let mut stmt = conn.prepare(sql)?;
    let rows = stmt.query_map([id], |r| r.get::<_, String>(0))?;
    rows.map(|r| Ok(serde_json::from_str(&r?)?)).collect()
}
fn record_operation(conn: &Connection, op: &str, hash: &str, job: &str) -> Result<()> {
    text(op, "操作标识", true, 100)?;
    conn.execute(
        "INSERT INTO operations(id,request_hash,result) VALUES(?1,?2,?3)",
        params![op, hash, encode(&json!({"jobId":job}))?],
    )?;
    Ok(())
}

impl AudioHost {
    #[cfg(feature = "desktop")]
    pub(crate) fn release_finished_capture(&self, dataset: &str, job: &str) -> Result<()> {
        let mut active = self.gate()?;
        let capture = active.take_capture(dataset, job);
        if let Some(writer) = capture.and_then(|c| c.writer) {
            writer.finalize().map_err(media::wav_error)?;
        }
        Ok(())
    }

    fn gate(&self) -> Result<MutexGuard<'_, Active>> {
        let mut active = self.active.lock().map_err(|_| bad_state())?;
        // 终态写盘失败后，只补写原回执。刷新、停止和恢复前的活动检查都经过这里。
        active.runs.retain(|job_id, run| {
            let Some(result) = &run.finished else {
                return true;
            };
            let Some(runtime) = run.runtime.upgrade() else {
                return false;
            };
            let Ok(store) = runtime.store.try_lock() else {
                return true;
            };
            if store.dataset_id != run.dataset {
                return false;
            }
            if result.as_ref().is_err_and(|e| e.code == "CANCELLED")
                && runtime
                    .stop_context(&store, &format!("audio:{job_id}:{}", run.generation))
                    .is_err()
            {
                return true;
            }
            worker::save_outcome(&store.conn, job_id, result).is_err()
        });
        Ok(active)
    }
    pub fn has_active(&self) -> bool {
        self.gate()
            .map_or(true, |a| a.capture.is_some() || !a.runs.is_empty())
    }
    pub fn microphone_requested(&self) -> bool {
        self.gate().is_ok_and(|a| {
            a.capture
                .as_ref()
                .is_some_and(|c| c.sequence == 0 && c.opened.elapsed() < Duration::from_secs(45))
        })
    }
    pub fn cancel_all(&self) {
        if let Ok(mut a) = self.gate() {
            a.capture.take();
            for (job, run) in a.runs.drain() {
                if let Some(rt) = run.runtime.upgrade() {
                    let _ =
                        rt.cancel_context(&run.dataset, &format!("audio:{job}:{}", run.generation));
                }
            }
        }
    }

    pub fn import_path(&self, runtime: &Arc<Runtime>, dataset: &str, path: &Path) -> Result<Value> {
        let dir = {
            let store = runtime.lock()?;
            check_dataset(&store, dataset)?;
            store.dir().join("assets")
        };
        let parent = path
            .parent()
            .ok_or_else(|| AppError::invalid("未选择文件。"))?;
        let directory = crate::safe_fs::SafeDir::open_root(parent)?;
        let crate::safe_fs::Entry::File(input) =
            directory.open_child(path.file_name().ok_or_else(bad_state)?)?
        else {
            return Err(AppError::invalid("请选择普通音频文件。"));
        };
        if input.metadata()?.len() > media::MAX_BYTES {
            return Err(AppError::invalid("请选择不超过 50 MiB 的普通音频文件。"));
        }
        let name = path
            .file_name()
            .and_then(|n| n.to_str())
            .ok_or_else(|| AppError::invalid("文件名无法读取。"))?;
        text(name, "音频名称", true, MAX_AUDIO_NAME_BYTES)?;
        let ext = path
            .extension()
            .and_then(|e| e.to_str())
            .unwrap_or("")
            .to_ascii_lowercase();
        let mut temp = tempfile::NamedTempFile::new_in(&dir)?;
        let (bytes, hash) = media::copy_and_hash(input, temp.as_file_mut())?;
        temp.as_file().sync_all()?;
        let mut job = Job::new("file", name.into(), BusinessLink::default());
        let mut peaks = Vec::new();
        let decoded = media::decode(temp.path(), &ext, |start, rate, samples| {
            job.add_part(start, samples);
            peaks.extend(samples.chunks((rate / 20) as usize).map(|window| {
                window.iter().map(|s| s.unsigned_abs()).max().unwrap_or(0)
            }));
            Ok(())
        })?;
        job.waveform = waveform(&peaks);
        if let Some(note) = &decoded.incomplete {
            job.coverage_note.push_str(note);
        }
        job.media = Some(decoded);
        let asset = FileAsset {
            id: id(),
            kind: AssetKind::Audio,
            name: name.into(),
            sha256: hash,
            bytes,
            status: AssetStatus::Available,
            created_at: now(),
        };
        job.asset_id = Some(asset.id.clone());
        let mut store = runtime.lock()?;
        check_dataset(&store, dataset)?;
        let tx = store.conn.transaction()?;
        put(&tx, "assets", &asset.id, &asset)?;
        job.save(&tx)?;
        let dest = dir.join(&asset.id);
        let saved = temp
            .persist_noclobber(&dest)
            .map_err(|_| AppError::new("AUDIO_IO", "音频副本未能保存。"))?;
        if let Err(e) = tx.commit() {
            drop(saved);
            let _ = fs::remove_file(&dest);
            return Err(e.into());
        }
        Ok(json!(job))
    }

    pub async fn handle(
        &self,
        runtime: &Arc<Runtime>,
        dataset: &str,
        command: AudioCommand,
    ) -> Result<Value> {
        let hash = digest(&serde_json::to_vec(&command)?);
        let mut a = self.gate()?;
        let mut store = runtime.lock()?;
        check_dataset(&store, dataset)?;
        let op = match &command {
            AudioCommand::Link { operation_id, .. }
            | AudioCommand::Manual { operation_id, .. }
            | AudioCommand::Correct { operation_id, .. }
            | AudioCommand::Start { operation_id, .. }
            | AudioCommand::Review { operation_id, .. } => Some(operation_id),
            _ => None,
        };
        if let Some(op) = op
            && let Some(old) = prior_operation(&store.conn, op, &hash)?
        {
            return view(&store.conn, old["jobId"].as_str().ok_or_else(bad_state)?);
        }
        if let AudioCommand::CleanVoice { job_id, confirmed } = &command {
            if !confirmed {
                return Err(AppError::invalid("请确认清理本次临时录音。"));
            }
            if a.capture.as_ref().is_some_and(|c| &c.job == job_id) || a.runs.contains_key(job_id) {
                return Err(AppError::new(
                    "MATERIAL_IN_USE",
                    "临时录音正在使用，请先结束录制或转写。",
                ));
            }
        }
        let discard_voice = matches!(&command, AudioCommand::CancelVoice { .. });
        let clean_voice = matches!(&command, AudioCommand::CleanVoice { .. });
        match command {
            AudioCommand::List => Ok(json!(
                list::<Job>(&store.conn, "audio_jobs")?
                    .into_iter()
                    .filter(|j| j.kind != "voice")
                    .collect::<Vec<_>>()
            )),
            AudioCommand::View { job_id } => view(&store.conn, &job_id),
            AudioCommand::Version { job_id, version_id } => {
                Ok(json!(read_version(&store.conn, &job_id, &version_id)?))
            }
            AudioCommand::VoiceList {
                session_id,
                turn_id,
            } => {
                let mut jobs = data::rows_for_turn(&store.conn, &session_id, &turn_id)?;
                for j in &mut jobs {
                    if j.status == "recording" && !a.capture.as_ref().is_some_and(|c| c.job == j.id)
                    {
                        j.status = "interrupted".into();
                        j.error = Some("上次录音尚未封存，可重新封存已写入的采样。".into());
                    }
                }
                let provider: Option<ProviderConfig> =
                    list::<ProviderConfig>(&store.conn, "providers")?
                        .into_iter()
                        .find(|p| p.purpose == Purpose::Asr);
                Ok(json!({"jobs":jobs,"provider":provider}))
            }
            AudioCommand::Link {
                job_id,
                expected_revision,
                operation_id,
                link,
            } => {
                let tx = store.conn.transaction()?;
                let mut job: Job = get(&tx, "audio_jobs", &job_id)?;
                job.check(expected_revision)?;
                if job.kind == "voice" {
                    return Err(AppError::invalid("语音输入绑定本场本题。"));
                }
                link.validate(&tx)?;
                job.link = link;
                if let Some(id) = &job.current_transcript_version_id {
                    let v: Transcript = get(&tx, "transcript_versions", id)?;
                    data::save_version(&tx, &mut job, v.segments, v.corrected)?;
                }
                job.save(&tx)?;
                record_operation(&tx, &operation_id, &hash, &job_id)?;
                tx.commit()?;
                view(&store.conn, &job_id)
            }
            AudioCommand::Manual {
                title,
                link,
                segments,
                operation_id,
            } => {
                let tx = store.conn.transaction()?;
                link.validate(&tx)?;
                text(&title, "稿件名称", true, 255)?;
                let mut job = Job::new("manual", title, link);
                job.coverage_note = "手工记录，音频覆盖范围未知。".into();
                job.save(&tx)?;
                data::save_version(&tx, &mut job, segments, true)?;
                job.save(&tx)?;
                record_operation(&tx, &operation_id, &hash, &job.id)?;
                tx.commit()?;
                view(&store.conn, &job.id)
            }
            AudioCommand::Correct {
                job_id,
                expected_revision,
                parent_id,
                segments,
                operation_id,
            } => {
                let tx = store.conn.transaction()?;
                let mut job: Job = get(&tx, "audio_jobs", &job_id)?;
                job.check(expected_revision)?;
                if job.kind == "voice" || parent_id != job.current_transcript_version_id {
                    return Err(AppError::new(
                        "VERSION_CONFLICT",
                        "稿件版本已变化，请重新选择。",
                    ));
                }
                data::save_version(&tx, &mut job, segments, true)?;
                job.save(&tx)?;
                record_operation(&tx, &operation_id, &hash, &job.id)?;
                tx.commit()?;
                view(&store.conn, &job.id)
            }
            AudioCommand::BeginVoice {
                session_id,
                turn_id,
            } => {
                let s = data::voice_turn(&store.conn, &session_id, &turn_id)?;
                if a.capture.is_some() {
                    return Err(AppError::invalid("请先结束当前录音。"));
                }
                let mut job = Job::new(
                    "voice",
                    "回答语音".into(),
                    BusinessLink {
                        application_id: s.application_id,
                        session_id: Some(session_id),
                        interview_id: None,
                    },
                );
                job.turn_id = Some(turn_id);
                job.status = "recording".into();
                job.save(&store.conn)?;
                a.capture = Some(Capture {
                    dataset: dataset.into(),
                    job: job.id.clone(),
                    opened: Instant::now(),
                    sequence: 0,
                    rate: 0,
                    frames: 0,
                    writer: None,
                });
                Ok(json!(job))
            }
            AudioCommand::VoiceChunk {
                job_id,
                sequence,
                sample_rate,
                samples,
            } => {
                let capture = a
                    .capture
                    .as_mut()
                    .filter(|c| c.job == job_id && c.dataset == dataset)
                    .ok_or_else(stopped)?;
                if sequence != capture.sequence
                    || samples.is_empty()
                    || samples.len() > 8192
                    || !matches!(sample_rate, 16000 | 44100 | 48000)
                    || (capture.rate != 0 && capture.rate != sample_rate)
                {
                    return Err(AppError::invalid("采样序列或采样率无效，请结束录音。"));
                }
                if capture.frames + samples.len() as u64 > u64::from(sample_rate) * 300 {
                    return Err(AppError::invalid(
                        "本次语音输入达到 5 分钟，请保存后分次录制。",
                    ));
                }
                if capture.writer.is_none() {
                    let file = data::create_temp(&store, &job_id)?;
                    capture.writer = Some(
                        hound::WavWriter::new(BufWriter::new(file), media::wav_spec(sample_rate))
                            .map_err(media::wav_error)?,
                    );
                    capture.rate = sample_rate;
                }
                let writer = capture.writer.as_mut().ok_or_else(bad_state)?;
                for sample in &samples {
                    writer.write_sample(*sample).map_err(media::wav_error)?;
                }
                writer.flush().map_err(media::wav_error)?;
                capture.frames += samples.len() as u64;
                capture.sequence += 1;
                Ok(json!(capture.sequence))
            }
            AudioCommand::SealVoice { job_id } => {
                // 前端已交完这个作业的采样。即使第一次读库失败，也要释放它的采集器。
                let capture = a.take_capture(dataset, &job_id);
                let mut job: Job = get(&store.conn, "audio_jobs", &job_id)?;
                if job.kind != "voice"
                    || !matches!(job.status.as_str(), "recording" | "interrupted" | "ready")
                {
                    return Err(stopped());
                }
                if job.media.is_some() {
                    return Ok(json!(job));
                }
                let mut recovered = job.clone();
                let result = (|| -> Result<()> {
                    if let Some(writer) = capture.and_then(|c| c.writer) {
                        writer.finalize().map_err(media::wav_error)?;
                    }
                    let Some(file) = data::open_temp(&store, &job_id)? else {
                        job.status = "discarded".into();
                        job.save(&store.conn)?;
                        return Err(AppError::invalid("未收到麦克风采样，请检查输入设备。"));
                    };
                    recovered.has_temporary_file = true;
                    recovered.media =
                        Some(media::decode_file(file, "wav", |start, _, samples| {
                            recovered.add_part(start, samples);
                            Ok(())
                        })?);
                    recovered.status = "ready".into();
                    recovered.error = None;
                    recovered.save(&store.conn)
                })();
                if let Err(error) = result {
                    if job.status != "discarded" {
                        job.status = "interrupted".into();
                        job.error = Some("录音未完成封存。已写入的采样保留，可重新封存。".into());
                        job.has_temporary_file = true;
                        if let Err(save_error) = job.save(&store.conn) {
                            store.log(&save_error.code);
                        }
                    }
                    return Err(error);
                }
                Ok(json!(recovered))
            }
            AudioCommand::AttachVoice { job_id } => {
                let job: Job = get(&store.conn, "audio_jobs", &job_id)?;
                if job.kind != "voice"
                    || job.status == "discarded"
                    || job.voice_text().trim().is_empty()
                {
                    return Err(AppError::invalid("没有可插入的语音文字。"));
                }
                data::voice_turn(
                    &store.conn,
                    job.link.session_id.as_deref().ok_or_else(bad_state)?,
                    job.turn_id.as_deref().ok_or_else(bad_state)?,
                )?;
                let parts = job.pending_text();
                Ok(
                    json!({"text":parts.iter().map(|p| p.body.as_str()).collect::<Vec<_>>().join("\n"), "partIds":parts.iter().map(|p| &p.id).collect::<Vec<_>>()}),
                )
            }
            AudioCommand::ConfirmVoice {
                job_id,
                part_ids,
                expected_revision,
                base_draft,
                start,
                end,
                preview,
            } => data::insert_voice(
                &mut store,
                &job_id,
                &part_ids,
                expected_revision,
                &base_draft,
                start,
                end,
                &preview,
            ),
            AudioCommand::Start {
                job_id,
                expected_revision,
                operation_id,
                provider_version,
                part_ids,
            } => {
                let job: Job = get(&store.conn, "audio_jobs", &job_id)?;
                job.check(expected_revision)?;
                let provider: ProviderConfig = get(&store.conn, "providers", "asr")
                    .map_err(|_| AppError::invalid("请先配置 ASR 服务。"))?;
                if provider.version != provider_version {
                    return Err(AppError::invalid("ASR 配置已变化，请重新确认。"));
                }
                if job.media.is_none()
                    || part_ids.is_empty()
                    || part_ids
                        .iter()
                        .collect::<std::collections::HashSet<_>>()
                        .len()
                        != part_ids.len()
                    || !part_ids.iter().all(|id| {
                        job.parts.iter().any(|p| {
                            &p.id == id
                                && matches!(
                                    p.status.as_str(),
                                    "pending" | "failed" | "interrupted" | "cancelled"
                                )
                        })
                    })
                {
                    return Err(AppError::invalid("请选择仍待识别或失败的音频区段。"));
                }
                let file = if let Some(id) = &job.asset_id {
                    let path = store.asset_path(&get::<FileAsset>(&store.conn, "assets", id)?)?;
                    let d =
                        crate::safe_fs::SafeDir::open_root(path.parent().ok_or_else(bad_state)?)?;
                    let crate::safe_fs::Entry::File(f) =
                        d.open_child(path.file_name().ok_or_else(bad_state)?)?
                    else {
                        return Err(bad_state());
                    };
                    f
                } else {
                    if !job.has_temporary_file {
                        return Err(AppError::invalid("本次临时录音已不可用。"));
                    }
                    data::open_temp(&store, &job.id)?
                        .ok_or_else(|| AppError::invalid("临时录音已缺失。"))?
                };
                let hash_expected = job
                    .asset_id
                    .as_ref()
                    .map(|id| get::<FileAsset>(&store.conn, "assets", id))
                    .transpose()?
                    .map(|a| a.sha256);
                let work = worker::Work::Asr {
                    file,
                    hash: hash_expected,
                    selected: part_ids,
                    provider: provider.version,
                };
                self.launch(
                    &mut a,
                    &mut store,
                    runtime,
                    dataset,
                    job,
                    (&operation_id, &hash),
                    work,
                )
            }
            AudioCommand::Review {
                job_id,
                expected_revision,
                operation_id,
                provider_version,
                transcript_version_id,
            } => {
                let job: Job = get(&store.conn, "audio_jobs", &job_id)?;
                job.check(expected_revision)?;
                let transcript: Transcript =
                    get(&store.conn, "transcript_versions", &transcript_version_id)?;
                if job.kind == "voice"
                    || transcript.job_id != job.id
                    || job.current_transcript_version_id.as_ref() != Some(&transcript.id)
                    || !transcript
                        .segments
                        .iter()
                        .any(|s| !s.text.trim().is_empty())
                {
                    return Err(AppError::invalid("请选择含文字的当前稿件。"));
                }
                let provider: ProviderConfig = get(&store.conn, "providers", "chat")
                    .map_err(|_| AppError::invalid("请先配置聊天服务。"))?;
                if provider.version != provider_version {
                    return Err(AppError::invalid("聊天配置已变化，请重新确认。"));
                }
                self.launch(
                    &mut a,
                    &mut store,
                    runtime,
                    dataset,
                    job,
                    (&operation_id, &hash),
                    worker::Work::Review {
                        transcript,
                        provider: provider.version,
                    },
                )
            }
            AudioCommand::Stop { job_id }
            | AudioCommand::CancelVoice { job_id }
            | AudioCommand::CleanVoice { job_id, .. } => {
                let discard = discard_voice;
                if (discard || clean_voice)
                    && get::<Job>(&store.conn, "audio_jobs", &job_id)?.kind != "voice"
                {
                    return Err(AppError::invalid("只能清理临时语音。"));
                }
                let context = if let Some(run) = a.runs.get_mut(&job_id) {
                    if run
                        .finished
                        .as_ref()
                        .is_some_and(|r| !r.as_ref().is_err_and(|e| e.code == "CANCELLED"))
                    {
                        return Err(AppError::new(
                            "WRITE_FAILED",
                            "转写或复盘已结束，结果等待写入。请检查磁盘后重试。",
                        ));
                    }
                    run.finished = Some(Err(stopped()));
                    Some(format!("audio:{job_id}:{}", run.generation))
                } else {
                    None
                };
                if discard
                    && a.capture
                        .as_ref()
                        .is_some_and(|c| c.job == job_id && c.dataset == dataset)
                {
                    a.capture.take();
                }
                drop(store);
                if let Some(context) = &context {
                    runtime.cancel_context(dataset, context)?;
                }
                let store = runtime.lock()?;
                check_dataset(&store, dataset)?;
                let mut job = if context.is_some() {
                    let saved = worker::save_cancelled(&store.conn, &job_id)?;
                    a.runs.remove(&job_id);
                    saved
                } else {
                    get::<Job>(&store.conn, "audio_jobs", &job_id)?
                };
                if discard || clean_voice {
                    data::remove_temp(&store, &mut job)?;
                    if job.answer_id.is_some() {
                        job.status = "sent".into();
                    } else if discard || job.voice_text().trim().is_empty() {
                        job.status = "discarded".into();
                    }
                    job.error = if clean_voice && job.status != "sent" && job.status != "discarded"
                    {
                        Some("录音副本已清理，已存文字仍可查看和插入。".into())
                    } else {
                        None
                    };
                    let tx = store.conn.unchecked_transaction()?;
                    job.save(&tx)?;
                    tx.commit()?;
                }
                Ok(json!(job))
            }
        }
    }
}
