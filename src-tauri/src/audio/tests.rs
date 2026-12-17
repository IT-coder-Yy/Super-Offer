use super::*;
#[path = "recovery_tests.rs"]
mod recovery_tests;
#[path = "voice_tests.rs"]
mod voice_tests;
#[derive(Clone, Copy, PartialEq, Debug)]
pub(super) enum Boundary {
    BeforePart(usize),
    PartReceived(usize),
    BeforeReview,
    ReviewReceived,
}
impl AudioHost {
    pub(super) fn test_boundary(&self, when: Boundary) {
        if let Some(hook) = &self.boundary {
            hook(when);
        }
    }
}
use crate::{
    interview::{InterviewSession, Turn},
    model::SaveProvider,
    store::Store,
    vault::Vault,
};
use std::{
    io::{Read, Write},
    net::{TcpListener, TcpStream},
    sync::atomic::{AtomicBool, Ordering},
    thread,
};

struct LocalVault;
impl Vault for LocalVault {
    fn get(&self, _: &str) -> Result<Option<String>> {
        Ok(Some("synthetic-test-only".into()))
    }
    fn set(&self, _: &str, _: &str) -> Result<()> {
        Ok(())
    }
    fn delete(&self, _: &str) -> Result<()> {
        Ok(())
    }
}
struct Fixture {
    _dir: tempfile::TempDir,
    runtime: Arc<Runtime>,
    dataset: String,
    host: AudioHost,
}
impl Fixture {
    fn new() -> Self {
        let dir = tempfile::tempdir().unwrap();
        let store = Store::open(dir.path().join("store")).unwrap();
        let dataset = store.dataset_id.clone();
        Self {
            _dir: dir,
            runtime: Runtime::new(store, Arc::new(LocalVault), Arc::new(|_| {})),
            dataset,
            host: AudioHost::default(),
        }
    }
    async fn cmd(&self, c: Value) -> Result<Value> {
        self.host
            .handle(
                &self.runtime,
                &self.dataset,
                serde_json::from_value(c).unwrap(),
            )
            .await
    }
    fn provider(&self, purpose: Purpose, endpoint: &str) -> ProviderConfig {
        self.runtime
            .save_provider(
                &self.dataset,
                SaveProvider {
                    purpose,
                    name: "受控服务".into(),
                    endpoint: endpoint.into(),
                    model: "fixture".into(),
                    expected_version: None,
                    key: None,
                    remove_key: false,
                },
            )
            .unwrap()
    }
    fn import(&self, seconds: usize) -> Job {
        let src = self._dir.path().join("user-original.wav");
        fs::write(
            &src,
            media::wav(&vec![1024; 16000 * seconds], 16000).unwrap(),
        )
        .unwrap();
        let original = fs::read(&src).unwrap();
        let job = serde_json::from_value(
            self.host
                .import_path(&self.runtime, &self.dataset, &src)
                .unwrap(),
        )
        .unwrap();
        assert_eq!(fs::read(src).unwrap(), original);
        job
    }
    fn job(&self, id: &str) -> Job {
        get(&self.runtime.lock().unwrap().conn, "audio_jobs", id).unwrap()
    }
    async fn finished(&self, id: &str) -> Job {
        for _ in 0..500 {
            let job = self.job(id);
            if !matches!(job.status.as_str(), "running" | "reviewing") {
                return job;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        panic!("本机受控任务未在期限内结束")
    }
}

#[test]
fn long_audio_names_round_trip_with_and_without_copies() {
    let f = Fixture::new();
    let wav = media::wav(&[1024; 1600], 16000).unwrap();
    let mut imported = Vec::new();
    for bytes in [240, 241, 255] {
        let name = format!(
            "{}{}.wav",
            "音".repeat((bytes - 4) / 3),
            "a".repeat((bytes - 4) % 3)
        );
        let path = f._dir.path().join(&name);
        fs::write(&path, &wav).unwrap();
        let job: Job =
            serde_json::from_value(f.host.import_path(&f.runtime, &f.dataset, &path).unwrap())
                .unwrap();
        imported.push((name, job));
    }
    let store = f.runtime.lock().unwrap();
    for include in [false, true] {
        let receipt = crate::backup::export(&store, include, false).unwrap();
        let root = tempfile::tempdir().unwrap();
        let mut target = Store::open(root.path()).unwrap();
        let preview = crate::backup::prepare_path(&target, Path::new(&receipt.path)).unwrap();
        let token = preview.preview.token.clone();
        crate::backup::commit(&mut target, preview, &token, true, false).unwrap();
        for (name, job) in &imported {
            let restored: Job = get(&target.conn, "audio_jobs", &job.id).unwrap();
            let asset: FileAsset =
                get(&target.conn, "assets", restored.asset_id.as_ref().unwrap()).unwrap();
            assert_eq!((&restored.title, &asset.name), (name, name));
            assert_eq!(
                asset.status,
                if include {
                    AssetStatus::Available
                } else {
                    AssetStatus::ExcludedByUser
                }
            );
            let copy = target.dir().join("assets").join(&asset.id);
            assert_eq!(copy.exists(), include);
            if include {
                assert_eq!(fs::read(copy).unwrap(), wav);
            }
            assert_eq!(fs::read(f._dir.path().join(name)).unwrap(), wav);
        }
    }
}

#[test]
fn waveform_uses_real_peaks_and_accepts_jobs_without_legacy_waveform() {
    let f = Fixture::new();
    let src = f._dir.path().join("peaks.wav");
    let samples = [vec![0; 800], vec![16384; 800], vec![i16::MIN; 800]].concat();
    fs::write(&src, media::wav(&samples, 16_000).unwrap()).unwrap();
    let mut value = f.host.import_path(&f.runtime, &f.dataset, &src).unwrap();
    let job: Job = serde_json::from_value(value.clone()).unwrap();
    assert_eq!(f.job(&job.id).waveform, vec![0, 127, 255]);
    value.as_object_mut().unwrap().remove("waveform");
    assert!(serde_json::from_value::<Job>(value).unwrap().waveform.is_empty());
    assert_eq!(waveform(&[0; 900]), vec![0; WAVEFORM_BARS]);
}

#[test]
fn decoded_frames_define_parts_and_damaged_tail_is_explicit() {
    let root = tempfile::tempdir().unwrap();
    for rate in [16000, 44100, 48000] {
        let path = root.path().join("tone.wav");
        let n = rate as usize * 30 + 127;
        let wav = media::wav(&vec![7; n], rate).unwrap();
        fs::write(&path, &wav).unwrap();
        let mut parts = vec![];
        let m = media::decode(&path, "wav", |start, _, samples| {
            parts.push((start, samples.len()));
            Ok(())
        })
        .unwrap();
        assert_eq!(
            parts,
            [(0, rate as usize * 30), (u64::from(rate) * 30, 127)]
        );
        assert_eq!(m.frames, n as u64);
        assert!(m.incomplete.is_none());
        assert!(media::decode(&path, "mp3", |_, _, _| Ok(())).is_err());
        fs::write(&path, &wav[..wav.len() - 1024]).unwrap();
        let short = media::decode(&path, "wav", |_, _, _| Ok(())).unwrap();
        assert!(short.frames < m.frames && short.frames > 0 && short.incomplete.is_some());
        fs::write(&path, &wav[..25]).unwrap();
        assert!(media::decode(&path, "wav", |_, _, _| Ok(())).is_err());
    }
}

#[test]
fn m4a_chapter_tracks_are_not_audio_tracks() {
    use symphonia::core::{
        codecs::{CodecParameters, audio::AudioCodecParameters, subtitle::SubtitleCodecParameters},
        formats::Track,
    };
    let audio = |id| {
        let mut t = Track::new(id);
        t.with_codec_params(CodecParameters::Audio(AudioCodecParameters::new()));
        t
    };
    let mut chapter = Track::new(1);
    chapter.with_codec_params(CodecParameters::Subtitle(SubtitleCodecParameters::new()));
    assert_eq!(
        media::one_audio_track(&[chapter, audio(2)], "m4a")
            .unwrap()
            .0
            .id,
        2
    );
    assert!(media::one_audio_track(&[audio(1), audio(2)], "m4a").is_err());
    assert!(media::one_audio_track(&[audio(1), Track::new(2)], "m4a").is_err());
}

#[test]
fn opposite_stereo_channels_remain_audible_and_zero_stays_silent() {
    let f = Fixture::new();
    let path = f._dir.path().join("stereo.wav");
    for (left, right, expected) in [(12000i16, -12000i16, 12000), (0, 12000, 6000), (0, 0, 0)] {
        let mut spec = media::wav_spec(16000);
        spec.channels = 2;
        let mut writer = hound::WavWriter::create(&path, spec).unwrap();
        for sign in [1, -1].into_iter().cycle().take(1600) {
            writer.write_sample(left * sign).unwrap();
            writer.write_sample(right * sign).unwrap();
        }
        writer.finalize().unwrap();
        let mut mono = vec![];
        media::decode(&path, "wav", |_, _, samples| {
            mono.extend_from_slice(samples);
            Ok(())
        })
        .unwrap();
        assert_eq!(mono.len(), 1600);
        assert!(mono.chunks_exact(2).all(|s| s == [expected, -expected]));
        let imported = f.host.import_path(&f.runtime, &f.dataset, &path).unwrap();
        assert_eq!(
            imported["parts"][0]["status"],
            if expected == 0 { "silent" } else { "pending" }
        );
    }
    let mut spec = media::wav_spec(16000);
    spec.channels = 2;
    let mut writer = hound::WavWriter::create(&path, spec).unwrap();
    let mut expected = vec![];
    for i in 0..128 {
        let (left, right, mono): (i16, i16, i16) = match i {
            0 => (12000, -12000, 12000),
            i if i % 2 == 1 => (0, 2000, 1000),
            _ => (0, -2000, -1000),
        };
        writer.write_sample(left).unwrap();
        writer.write_sample(right).unwrap();
        expected.push(mono);
    }
    writer.finalize().unwrap();
    let mut actual = vec![];
    media::decode(&path, "wav", |_, _, samples| {
        actual.extend_from_slice(samples);
        Ok(())
    })
    .unwrap();
    assert_eq!(actual, expected);
    let mut writer = hound::WavWriter::create(&path, spec).unwrap();
    for i in 0..16000 {
        writer.write_sample(10000_i16).unwrap();
        writer
            .write_sample(if i / 16 % 2 == 0 {
                -12499_i16
            } else {
                -12501_i16
            })
            .unwrap();
    }
    writer.finalize().unwrap();
    actual.clear();
    media::decode(&path, "wav", |_, _, samples| {
        actual.extend_from_slice(samples);
        Ok(())
    })
    .unwrap();
    assert_eq!(actual.len(), 16000);
    assert!(actual.iter().all(|s| *s != 0));
    let steps = actual.windows(2).map(|pair| pair[0].abs_diff(pair[1]));
    assert_eq!(steps.max(), Some(1));

    for (left, right, at_positive_peak) in [
        (89_i16, -104_i16, 8150_i16),
        (-89, 104, -8150),
        (-104, 89, -9650),
        (104, -89, 9650),
        (100, -101, 9950),
        (20, -100, -4000),
        (100, -40, 3000),
        (100, 99, 9950),
    ] {
        let mut writer = hound::WavWriter::create(&path, spec).unwrap();
        for k in (-100..=100).cycle().take(16000) {
            writer.write_sample(k * left).unwrap();
            writer.write_sample(k * right).unwrap();
        }
        writer.finalize().unwrap();
        actual.clear();
        media::decode(&path, "wav", |_, _, samples| {
            actual.extend_from_slice(samples);
            Ok(())
        })
        .unwrap();
        let peak = actual.iter().map(|s| s.unsigned_abs()).max().unwrap();
        let imported = f.host.import_path(&f.runtime, &f.dataset, &path).unwrap();
        assert_eq!(actual.len(), 16000);
        assert_eq!(
            (peak, imported["parts"][0]["status"].as_str()),
            (at_positive_peak.unsigned_abs(), Some("pending")),
            "左右声道增益 {left}/{right}"
        );
        assert_eq!(
            [actual[0], actual[100], actual[200]],
            [-at_positive_peak, 0, at_positive_peak]
        );
    }
}

#[test]
#[ignore = "先用 tests/make-audio-fixtures.ps1 生成自有合成素材，再设置 SUPER_OFFER_SYNTH_AUDIO_DIR 执行"]
fn three_system_encoded_formats_round_trip_through_file_entry() {
    let fixture = Fixture::new();
    let dir = std::path::PathBuf::from(
        std::env::var_os("SUPER_OFFER_SYNTH_AUDIO_DIR").expect("缺少合成文件目录"),
    );
    for ext in ["wav", "mp3", "m4a"] {
        let input = dir.join(format!("tone.{ext}"));
        let before = fs::read(&input).unwrap();
        let mut decoded = vec![];
        let m = media::decode(&input, ext, |_, _, samples| {
            decoded.extend_from_slice(samples);
            Ok(())
        })
        .unwrap();
        assert_eq!(m.sample_rate, 44100);
        assert_eq!(m.channels, 2);
        assert!((44100..=48000).contains(&m.frames), "实际帧数 {}", m.frames);
        assert!(decoded.iter().any(|s| s.unsigned_abs() > 1000));
        let j: Job = serde_json::from_value(
            fixture
                .host
                .import_path(&fixture.runtime, &fixture.dataset, &input)
                .unwrap(),
        )
        .unwrap();
        assert_eq!(j.parts.len(), 1);
        let asset: FileAsset = get(
            &fixture.runtime.lock().unwrap().conn,
            "assets",
            j.asset_id.as_ref().unwrap(),
        )
        .unwrap();
        assert_eq!(asset.sha256, digest(&before));
        assert_eq!(fs::read(input).unwrap(), before);
        if ext == "m4a" {
            // 在自有样本上标记加密音轨类型，宿主不能将它当作普通 AAC 发送。
            let mut marked = before.clone();
            let header = marked.windows(4).position(|b| b == b"mp4a").unwrap();
            marked[header..header + 4].copy_from_slice(b"enca");
            let path = fixture._dir.path().join("protected.m4a");
            fs::write(&path, marked).unwrap();
            assert!(
                fixture
                    .host
                    .import_path(&fixture.runtime, &fixture.dataset, &path)
                    .is_err()
            );
        }
        println!(
            "{ext}: {} B, {} Hz, {} channels, {} decoded frames, {} WAV bytes, warning {:?}",
            asset.bytes,
            m.sample_rate,
            m.channels,
            m.frames,
            media::wav(&decoded, m.sample_rate).unwrap().len(),
            m.incomplete
        );
    }
}

#[test]
fn variable_bitrate_tagged_layer_three_decodes_mono_and_stereo_without_fabricating_speech() {
    let f = Fixture::new();
    for (suffix, mode, channels) in [("mono", 0xc0, 1), ("stereo", 0x00, 2)] {
        let mut bytes = b"ID3\x03\x00\x00\x00\x00\x00\x00".to_vec();
        for index in [9, 10, 9, 10, 9, 10] {
            let bitrate = if index == 9 { 128000 } else { 160000 };
            let len = 144 * bitrate / 44100;
            bytes.extend_from_slice(&[0xff, 0xfb, index << 4, mode]);
            bytes.resize(bytes.len() + len - 4, 0); // Layer III 空频带，量化频谱全零。
        }
        let path = f._dir.path().join(format!("silence-{suffix}.mp3"));
        fs::write(&path, bytes).unwrap();
        let j: Job =
            serde_json::from_value(f.host.import_path(&f.runtime, &f.dataset, &path).unwrap())
                .unwrap();
        let media = j.media.unwrap();
        assert_eq!(media.frames, 6 * 1152);
        assert_eq!(media.channels, channels);
        assert_eq!(j.parts[0].status, "silent");
    }
}

struct Server {
    endpoint: String,
    requests: Arc<Mutex<Vec<Vec<u8>>>>,
    stop: Arc<AtomicBool>,
    thread: Option<thread::JoinHandle<()>>,
}
impl Server {
    fn new(reply: impl Fn(usize, &[u8]) -> (u16, String, Duration) + Send + 'static) -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        listener.set_nonblocking(true).unwrap();
        let endpoint = format!("http://{}", listener.local_addr().unwrap());
        let requests = Arc::new(Mutex::new(vec![]));
        let recorded = Arc::clone(&requests);
        let stop = Arc::new(AtomicBool::new(false));
        let stopping = Arc::clone(&stop);
        let thread = thread::spawn(move || {
            while !stopping.load(Ordering::SeqCst) {
                let Ok((mut stream, _)) = listener.accept() else {
                    thread::sleep(Duration::from_millis(4));
                    continue;
                };
                stream.set_nonblocking(false).unwrap();
                stream
                    .set_read_timeout(Some(Duration::from_secs(4)))
                    .unwrap();
                let Some(req) = read_request(&mut stream) else {
                    continue;
                };
                let i = {
                    let mut rec = recorded.lock().unwrap();
                    rec.push(req.clone());
                    rec.len() - 1
                };
                let (status, content, delay) = reply(i, &req);
                thread::sleep(delay);
                let response = format!(
                    "HTTP/1.1 {status} Test\r\nContent-Type: {}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{content}",
                    if content.starts_with("data:") {
                        "text/event-stream"
                    } else {
                        "application/json"
                    },
                    content.len()
                );
                let _ = stream.write_all(response.as_bytes());
            }
        });
        Self {
            endpoint,
            requests,
            stop,
            thread: Some(thread),
        }
    }
}
impl Drop for Server {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::SeqCst);
        if let Some(t) = self.thread.take() {
            t.join().unwrap();
        }
    }
}
fn read_request(s: &mut TcpStream) -> Option<Vec<u8>> {
    let mut data = vec![];
    let mut chunk = [0; 8192];
    loop {
        let n = s.read(&mut chunk).ok()?;
        if n == 0 {
            return None;
        }
        data.extend_from_slice(&chunk[..n]);
        if let Some(end) = data.windows(4).position(|w| w == b"\r\n\r\n") {
            let header = std::str::from_utf8(&data[..end]).ok()?.to_ascii_lowercase();
            let n: usize = header
                .lines()
                .find_map(|l| l.strip_prefix("content-length:"))?
                .trim()
                .parse()
                .ok()?;
            if data.len() >= end + 4 + n {
                return Some(data);
            }
        }
    }
}
fn reply(value: Value) -> (u16, String, Duration) {
    (200, value.to_string(), Duration::ZERO)
}
async fn start(f: &Fixture, j: &Job, provider: &str, ids: Vec<&String>) {
    f.cmd(json!({"kind":"start","jobId":j.id,"expectedRevision":j.revision,"providerVersion":provider,"operationId":id(),"partIds":ids})).await.unwrap();
}
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn failed_recovery_write_can_retry_and_still_back_up() {
    let mut f = Fixture::new();
    let runtime = Arc::clone(&f.runtime);
    f.host.boundary = Some(Arc::new(move |at| {
        if at == Boundary::PartReceived(2) {
            runtime
                .lock()
                .unwrap()
                .conn
                .execute_batch(
                    "CREATE TEMP TRIGGER fail_job_save BEFORE UPDATE ON audio_jobs
                 BEGIN SELECT RAISE(ABORT,'simulated write failure'); END;",
                )
                .unwrap();
        }
    }));
    let job = f.import(31);
    let srv = Server::new(|i, _| reply(json!({"text":format!("受控文字 {i}")})));
    let provider = f.provider(Purpose::Asr, &srv.endpoint);
    start(
        &f,
        &job,
        &provider.version,
        job.parts.iter().map(|p| &p.id).collect(),
    )
    .await;
    tokio::time::timeout(Duration::from_secs(10), async {
        // 写盘仍被阻断，后台已结束，但宿主持有回执直到能补写。
        while !f
            .host
            .active
            .lock()
            .unwrap()
            .runs
            .get(&job.id)
            .is_some_and(|run| run.finished.is_some())
        {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .unwrap();

    let store = f.runtime.lock().unwrap();
    let before: Job = get(&store.conn, "audio_jobs", &job.id).unwrap();
    assert_eq!(before.parts[1].status, "running");
    let prior = before.current_transcript_version_id.unwrap();
    let version_count = || {
        list::<Transcript>(&store.conn, "transcript_versions")
            .unwrap()
            .len()
    };
    assert_eq!(version_count(), 1);
    assert!(recover_local(&store).is_err());
    let after_failure = version_count();
    store
        .conn
        .execute_batch("DROP TRIGGER fail_job_save")
        .unwrap();
    recover_local(&store).unwrap();
    recover_local(&store).unwrap();
    let receipt = crate::backup::export(&store, true, false);
    assert!(
        receipt.is_ok(),
        "恢复再写失败后有 {after_failure} 版，重试后有 {} 版，备份错误 {:?}",
        version_count(),
        receipt.err()
    );
    assert_eq!((after_failure, version_count()), (1, 2));
    let recovered: Job = get(&store.conn, "audio_jobs", &job.id).unwrap();
    let saved: Transcript = get(
        &store.conn,
        "transcript_versions",
        recovered.current_transcript_version_id.as_ref().unwrap(),
    )
    .unwrap();
    assert_eq!(saved.parent_id, Some(prior));
    assert_eq!(
        saved
            .segments
            .iter()
            .map(|s| s.text.as_str())
            .collect::<Vec<_>>(),
        ["受控文字 0", "受控文字 1"]
    );
    assert_eq!(srv.requests.lock().unwrap().len(), 2);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn legacy_recovery_preserves_checkpoint_ids_and_only_accepts_identical_retries() {
    let f = Fixture::new();
    let imported = f.import(1);
    f.cmd(json!({"kind":"correct","jobId":imported.id,"expectedRevision":imported.revision,"parentId":null,
        "operationId":id(),"segments":[{"id":id(),"speaker":"本人","source":"user_recollection","text":"校对的旧注记"}]})).await.unwrap();
    let mut pending = f.job(&imported.id);
    let srv = Server::new(|_, _| reply(json!({"text":"已收到的合成回答"})));
    let provider = f.provider(Purpose::Asr, &srv.endpoint);
    start(&f, &pending, &provider.version, vec![&pending.parts[0].id]).await;
    let completed = f.finished(&imported.id).await;
    let store = f.runtime.lock().unwrap();
    let conn = &store.conn;
    let written: Transcript = get(
        conn,
        "transcript_versions",
        completed.current_transcript_version_id.as_ref().unwrap(),
    )
    .unwrap();
    assert_eq!(written.parent_id, pending.current_transcript_version_id);
    assert_eq!(written.segments.len(), 2);

    // 旧版第二次写入失败时，已存的任务结果和稿本还在，作业仍指向上一版。
    pending.status = "running".into();
    pending.parts[0].status = "running".into();
    pending.parts[0].task_id = completed.parts[0].task_id.clone();
    pending.save(conn).unwrap();
    recover_local(&store).unwrap();
    recover_local(&store).unwrap();
    let mut current: Job = get(conn, "audio_jobs", &pending.id).unwrap();
    assert_eq!(
        current.current_transcript_version_id.as_ref(),
        Some(&written.id)
    );
    assert_eq!(current.parts[0].body, "已收到的合成回答");
    assert_eq!(
        list::<Transcript>(conn, "transcript_versions")
            .unwrap()
            .len(),
        2
    );

    // 有的旧库已重试成功，留下两个分别可能被报告引用的 ID。
    let mut retry = written.clone();
    retry.id = id();
    retry.created_at = now();
    conn.execute(
        "INSERT INTO transcript_versions(id, job_id, data) VALUES(?1, ?2, ?3)",
        params![retry.id, retry.job_id, encode(&retry).unwrap()],
    )
    .unwrap();
    current.current_transcript_version_id = Some(retry.id.clone());
    current.save(conn).unwrap();
    recover_local(&store).unwrap();
    drop(store);
    let segment_id = pending.parts[0].id.clone();
    let chat = Server::new(move |_, _| {
        let points = json!({"points":[{"kind":"practice","segmentId":segment_id,"quote":"合成回答","text":"请举例。"}]}).to_string();
        (
            200,
            format!(
                "data: {}\n\ndata: [DONE]\n\n",
                json!({"choices":[{"delta":{"content":points}}]})
            ),
            Duration::ZERO,
        )
    });
    let provider = f.provider(Purpose::Chat, &chat.endpoint);
    f.cmd(json!({"kind":"review","jobId":current.id,"expectedRevision":current.revision,"operationId":id(),
        "providerVersion":provider.version,"transcriptVersionId":retry.id})).await.unwrap();
    assert_eq!(f.finished(&current.id).await.status, "completed");
    let store = f.runtime.lock().unwrap();
    let conn = &store.conn;
    let receipt = crate::backup::export(&store, false, false).unwrap();
    let target_dir = tempfile::tempdir().unwrap();
    let mut target = Store::open(target_dir.path()).unwrap();
    let preview = crate::backup::prepare_path(&target, Path::new(&receipt.path)).unwrap();
    let token = preview.preview.token.clone();
    crate::backup::commit(&mut target, preview, &token, true, false).unwrap();
    let restored: Job = get(&target.conn, "audio_jobs", &current.id).unwrap();
    assert_eq!(
        restored.current_transcript_version_id,
        current.current_transcript_version_id
    );
    for version in [&written, &retry] {
        let restored: Transcript = get(&target.conn, "transcript_versions", &version.id).unwrap();
        assert_eq!(encode(&restored).unwrap(), encode(version).unwrap());
    }
    let reports = list::<Review>(&target.conn, "audio_reviews").unwrap();
    assert_eq!(reports.len(), 1);
    assert_eq!(reports[0].transcript_version_id, retry.id);
    assert_eq!(reports[0].points[0].quote, "合成回答");
    for change in [
        "'$.segments[0].text', '不同的校对文字'",
        "'$.corrected', json('true')",
        "'$.parts[0].taskId', null",
    ] {
        let tx = conn.unchecked_transaction().unwrap();
        tx.execute(
            &format!("UPDATE transcript_versions SET data=json_set(data,{change}) WHERE id=?1"),
            [&retry.id],
        )
        .unwrap();
        assert!(validate_database(&tx).is_err(), "不应接受分叉 {change}");
        let mut stale = current.clone();
        stale.current_transcript_version_id = written.parent_id.clone();
        data::checkpoint_recovered(&tx, &mut stale).unwrap();
        assert_eq!(stale.current_transcript_version_id, written.parent_id);
        assert!(stale.error.as_deref().unwrap().contains("核对版本"));
        assert_eq!(
            list::<Transcript>(&tx, "transcript_versions")
                .unwrap()
                .len(),
            3
        );
    }
    assert_eq!(srv.requests.lock().unwrap().len(), 1);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn partial_asr_retries_only_selected_part_and_preserves_original_and_prior_text() {
    let f = Fixture::new();
    let j = f.import(61);
    let srv = Server::new(|i, _| {
        if i == 1 {
            (413, "{}".into(), Duration::ZERO)
        } else {
            reply(json!({"text":format!("受控文字 {i}")}))
        }
    });
    let provider = f.provider(Purpose::Asr, &srv.endpoint);
    start(
        &f,
        &j,
        &provider.version,
        j.parts.iter().map(|p| &p.id).collect(),
    )
    .await;
    let partial = f.finished(&j.id).await;
    assert_eq!(partial.status, "partial", "{:?}", partial.error);
    assert_eq!(
        partial
            .parts
            .iter()
            .map(|p| p.status.as_str())
            .collect::<Vec<_>>(),
        ["completed", "failed", "completed"]
    );
    let old = partial.current_transcript_version_id.clone().unwrap();
    let prior: Transcript =
        get(&f.runtime.lock().unwrap().conn, "transcript_versions", &old).unwrap();
    assert_eq!(prior.segments.len(), 2);
    assert!(prior.segments.iter().all(|s| s.speaker == "未知"));
    assert!(!prior.corrected && prior.coverage_note.contains("无法核验"));
    start(&f, &partial, &provider.version, vec![&partial.parts[1].id]).await;
    let completed = f.finished(&j.id).await;
    assert_eq!(completed.status, "completed", "{:?}", completed.error);
    let store = f.runtime.lock().unwrap();
    let t: Transcript = get(
        &store.conn,
        "transcript_versions",
        completed.current_transcript_version_id.as_ref().unwrap(),
    )
    .unwrap();
    assert_eq!(t.segments.len(), 3);
    assert_eq!(
        t.segments.iter().map(|s| &s.id).collect::<Vec<_>>(),
        j.parts.iter().map(|p| &p.id).collect::<Vec<_>>()
    );
    assert_eq!(
        get::<Transcript>(&store.conn, "transcript_versions", &old)
            .unwrap()
            .segments
            .len(),
        2
    );
    let req = srv.requests.lock().unwrap();
    assert_eq!(req.len(), 4);
    for r in req.iter() {
        let header = String::from_utf8_lossy(r);
        assert!(header.contains("filename=\"part.wav\""));
        assert!(!header.contains("user-original"));
        assert!(r.windows(4).any(|s| s == b"RIFF"));
    }
    validate_database(&store.conn).unwrap();
    let obsolete = t.id.clone();
    let tx = store.conn.unchecked_transaction().unwrap();
    tx.execute(
        "UPDATE transcript_versions SET data=json_set(data,'$.parentId',id) WHERE id=?1",
        [&obsolete],
    )
    .unwrap();
    assert!(validate_database(&tx).is_err());
    tx.rollback().unwrap();
    let tx = store.conn.unchecked_transaction().unwrap();
    tx.execute(
        "UPDATE audio_jobs SET data=json_set(data,'$.assetId','wrong') WHERE id=?1",
        [&j.id],
    )
    .unwrap();
    assert!(validate_database(&tx).is_err());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn stop_prevents_new_parts_even_after_a_late_response() {
    let f = Fixture::new();
    let j = f.import(61);
    let srv = Server::new(|_, _| {
        (
            200,
            json!({"text":"晚到文字"}).to_string(),
            Duration::from_millis(420),
        )
    });
    let provider = f.provider(Purpose::Asr, &srv.endpoint);
    start(
        &f,
        &j,
        &provider.version,
        j.parts.iter().map(|p| &p.id).collect(),
    )
    .await;
    for _ in 0..200 {
        if !srv.requests.lock().unwrap().is_empty() {
            break;
        }
        tokio::time::sleep(Duration::from_millis(8)).await;
    }
    assert!(
        asset_in_use(
            &f.runtime.lock().unwrap().conn,
            j.asset_id.as_ref().unwrap()
        )
        .unwrap()
    );
    f.cmd(json!({"kind":"stop","jobId":j.id})).await.unwrap();
    tokio::time::sleep(Duration::from_millis(650)).await;
    assert_eq!(srv.requests.lock().unwrap().len(), 1);
    let saved = f.job(&j.id);
    assert_eq!(saved.status, "cancelled");
    assert!(saved.parts.iter().all(|p| p.body.is_empty()));
    assert!(!f.host.has_active());
    assert!(
        !asset_in_use(
            &f.runtime.lock().unwrap().conn,
            j.asset_id.as_ref().unwrap()
        )
        .unwrap()
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn reports_freeze_exact_quotes_even_when_edited_while_running() {
    let f = Fixture::new();
    let segment = id();
    let seg = |text: &str| json!({"id":segment,"text":text,"speaker":"未知","source":"user_recollection"});
    let imported = f.import(1);
    let first=f.cmd(json!({"kind":"correct","jobId":imported.id,"expectedRevision":imported.revision,"parentId":null,"segments":[seg("最早的话")],"operationId":id()})).await.unwrap();
    let j: Job = serde_json::from_value(first["job"].clone()).unwrap();
    let first_id = j.current_transcript_version_id.clone().unwrap();
    let segment_for_reply = segment.clone();
    let srv = Server::new(move |i, req| {
        let quote = match i {
            0 => "最早的话",
            1 => "改过的话",
            _ => "凭空猜测",
        };
        let request = String::from_utf8_lossy(req);
        if i < 2 {
            assert!(request.contains(quote));
        }
        let raw=json!({"points":[{"kind":"ai_inference","segmentId":segment_for_reply,"quote":quote,"text":"可补充演算依据。"}]}).to_string();
        let body = format!(
            "data: {}\n\ndata: [DONE]\n\n",
            json!({"choices":[{"delta":{"content":raw}}]})
        );
        (200, body, Duration::from_millis(200))
    });
    let chat = f.provider(Purpose::Chat, &srv.endpoint);
    let review = |job: &Job| json!({"kind":"review","jobId":job.id,"expectedRevision":job.revision,"operationId":id(),"providerVersion":chat.version,"transcriptVersionId":job.current_transcript_version_id});
    f.cmd(review(&j)).await.unwrap();
    let running = f.job(&j.id);
    let edit=f.cmd(json!({"kind":"correct","jobId":j.id,"expectedRevision":running.revision,"parentId":first_id,"segments":[seg("改过的话")],"operationId":id()})).await.unwrap();
    let second_id = edit["job"]["currentTranscriptVersionId"]
        .as_str()
        .unwrap()
        .to_owned();
    let ready = f.finished(&j.id).await;
    f.cmd(review(&ready)).await.unwrap();
    let ready = f.finished(&j.id).await;
    f.cmd(review(&ready)).await.unwrap();
    let ready = f.finished(&j.id).await;
    assert_eq!(ready.status, "failed");
    let store = f.runtime.lock().unwrap();
    let reports = list::<Review>(&store.conn, "audio_reviews").unwrap();
    assert_eq!(reports.len(), 2);
    assert_eq!(
        (
            &reports[0].transcript_version_id,
            reports[0].points[0].quote.as_str()
        ),
        (&first_id, "最早的话")
    );
    assert_eq!(
        (
            &reports[1].transcript_version_id,
            reports[1].points[0].quote.as_str()
        ),
        (&second_id, "改过的话")
    );
    let t: Transcript = get(&store.conn, "transcript_versions", &second_id).unwrap();
    let reply = |id: &str, kind: &str| {
        json!({"points":[{"kind":kind,"segmentId":id,"quote":"改过的话","text":"改过的话"}]})
            .to_string()
    };
    let valid = reply(&segment, "practice");
    assert_eq!(data::review_points(&valid, &t).unwrap()[0].kind, "practice");
    let error = |raw: &str| data::review_points(raw, &t).unwrap_err().code;
    assert_eq!(error(&format!("[{valid}]")), "REVIEW_FORMAT");
    assert_eq!(error(r#"{"points":[]}"#), "REVIEW_FORMAT");
    assert_eq!(error(&reply(&segment, "unknown")), "REVIEW_FORMAT");
    assert_eq!(
        error(&valid.replace("改过的话", "最早的话")),
        "REVIEW_EVIDENCE"
    );
    assert_eq!(error(&reply(&id(), "ai_inference")), "REVIEW_EVIDENCE");
    assert_eq!(
        error(&reply(&segment, "recruiter_feedback")),
        "REVIEW_EVIDENCE"
    );
    validate_database(&store.conn).unwrap();
    // 模拟聊天已成功落在 tasks、进程尚未来得及发布音频报告的窄窗口。
    let tx = store.conn.unchecked_transaction().unwrap();
    let source = &reports[1];
    let task: ModelTask = get(&tx, "tasks", &source.task_id).unwrap();
    let mut interrupted: Job = get(&tx, "audio_jobs", &j.id).unwrap();
    interrupted.status = "reviewing".into();
    interrupted.review_context = Some(task.context_id);
    interrupted.save(&tx).unwrap();
    tx.execute("DELETE FROM audio_reviews WHERE id=?1", [&source.id])
        .unwrap();
    sanitize_after_restore(&tx).unwrap();
    let recovered = list::<Review>(&tx, "audio_reviews").unwrap();
    assert_eq!(recovered.len(), 2);
    assert_eq!(recovered[1].points, source.points);
    assert_eq!(recovered[1].transcript_version_id, second_id);
    tx.rollback().unwrap();
    drop(store);
    crate::backup_tests::check_audio_history_after_cleanup(
        &f.runtime,
        &f.dataset,
        &j.id,
        j.asset_id.as_ref().unwrap(),
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn stopped_before_dispatch_between_parts_and_after_receipt_never_dispatches_again() {
    use std::sync::mpsc;
    for (point, count) in [
        (Boundary::BeforePart(1), 0),
        (Boundary::BeforePart(2), 1),
        (Boundary::PartReceived(1), 1),
        (Boundary::BeforeReview, 0),
        (Boundary::ReviewReceived, 1),
    ] {
        let mut f = Fixture::new();
        let (entered, arrived) = mpsc::sync_channel(1);
        let (release, wait) = mpsc::sync_channel::<()>(1);
        let wait = Mutex::new(wait);
        f.host.boundary = Some(Arc::new(move |at| {
            if at == point {
                entered.send(()).unwrap();
                wait.lock()
                    .unwrap()
                    .recv_timeout(Duration::from_secs(10))
                    .unwrap();
            }
        }));
        let j = f.import(31);
        let segment = id();
        let reference = segment.clone();
        let srv = Server::new(move |_, req| {
            if String::from_utf8_lossy(req).contains("chat/completions") {
                let raw=json!({"points":[{"kind":"ai_inference","segmentId":reference,"quote":"原文","text":"推测"}]}).to_string();
                return (
                    200,
                    format!(
                        "data: {}\n\ndata: [DONE]\n\n",
                        json!({"choices":[{"delta":{"content":raw}}]})
                    ),
                    Duration::ZERO,
                );
            }
            reply(json!({"text":"本机已收到的文字"}))
        });
        if matches!(point, Boundary::BeforeReview | Boundary::ReviewReceived) {
            let cfg = f.provider(Purpose::Chat, &srv.endpoint);
            let corrected=f.cmd(json!({"kind":"correct","jobId":j.id,"expectedRevision":j.revision,"parentId":null,"operationId":id(),"segments":[{"id":segment,"text":"原文","speaker":"未知","source":"user_recollection"}]})).await.unwrap();
            let saved: Job = serde_json::from_value(corrected["job"].clone()).unwrap();
            f.cmd(json!({"kind":"review","jobId":j.id,"expectedRevision":saved.revision,"transcriptVersionId":saved.current_transcript_version_id,"operationId":id(),"providerVersion":cfg.version})).await.unwrap();
        } else {
            let cfg = f.provider(Purpose::Asr, &srv.endpoint);
            start(
                &f,
                &j,
                &cfg.version,
                j.parts.iter().map(|p| &p.id).collect(),
            )
            .await;
        }
        arrived
            .recv_timeout(Duration::from_secs(10))
            .expect("未到达受控停止点");
        let response = f.cmd(json!({"kind":"stop","jobId":j.id})).await.unwrap();
        assert_eq!(response["status"], "cancelled");
        release.send(()).unwrap();
        tokio::time::sleep(Duration::from_millis(240)).await;
        assert_eq!(
            srv.requests.lock().unwrap().len(),
            count,
            "停止窗口 {point:?}"
        );
        let job = f.job(&j.id);
        assert_eq!(job.status, "cancelled");
        let store = f.runtime.lock().unwrap();
        assert!(
            list::<Review>(&store.conn, "audio_reviews")
                .unwrap()
                .is_empty()
        );
        if matches!(point, Boundary::BeforePart(2) | Boundary::PartReceived(1)) {
            assert_eq!(job.parts[0].body, "本机已收到的文字");
        }
        validate_database(&store.conn).unwrap();
    }
}

fn waiting(f: &Fixture, provider: ProviderConfig) -> (String, String) {
    let sid = id();
    let tid = id();
    let mut s:InterviewSession=serde_json::from_value(json!({"id":sid,"revision":1,"createdAt":now(),"updatedAt":now(),"sources":[],"contribution":"","role":"测试","stage":"测试","focus":"","mode":"practice","questionCount":1,"provider":provider,"status":"waiting_answer","draft":"原草稿","turns":[],"reportIds":[],"finished":false,"partial":""})).unwrap();
    s.turns.push(Turn {
        id: tid.clone(),
        main_number: 1,
        follow_up: 0,
        question: "合成题".into(),
        evidence_ids: vec![],
        answer: None,
        closed: false,
    });
    let store = f.runtime.lock().unwrap();
    put(&store.conn, "interview_sessions", &sid, &s).unwrap();
    (sid, tid)
}
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn voice_capture_retries_and_only_saved_matching_answer_cleans_recording() {
    let f = Fixture::new();
    let srv = Server::new(|i, _| {
        if i == 0 {
            (500, "{}".into(), Duration::ZERO)
        } else {
            reply(json!({"text":"合成输入"}))
        }
    });
    let asr = f.provider(Purpose::Asr, &srv.endpoint);
    let chat = f.provider(Purpose::Chat, &srv.endpoint);
    let (sid, tid) = waiting(&f, chat);
    let begin = || json!({"kind":"begin_voice","sessionId":sid,"turnId":tid});
    let dropped = f.cmd(begin()).await.unwrap();
    assert!(f.host.microphone_requested());
    assert!(
        f.cmd(json!({"kind":"seal_voice","jobId":dropped["id"]}))
            .await
            .is_err()
    );
    assert!(!f.host.microphone_requested());
    let j = f.cmd(begin()).await.unwrap();
    let jid = j["id"].as_str().unwrap();
    assert_eq!(
        f.cmd(json!({"kind":"clean_voice","jobId":jid,"confirmed":true}))
            .await
            .unwrap_err()
            .code,
        "MATERIAL_IN_USE"
    );
    let chunk = |i, u| json!({"kind":"voice_chunk","jobId":jid,"sequence":i,"sampleRate":16000,"samples":vec![u;1024]});
    assert!(f.cmd(chunk(1, 100_i16)).await.is_err());
    f.cmd(chunk(0, 100_i16)).await.unwrap();
    assert!(!f.host.microphone_requested());
    let j: Job = serde_json::from_value(
        f.cmd(json!({"kind":"seal_voice","jobId":jid}))
            .await
            .unwrap(),
    )
    .unwrap();
    start(&f, &j, &asr.version, vec![&j.parts[0].id]).await;
    let failed = f.finished(jid).await;
    assert_eq!(failed.parts[0].status, "failed");
    assert!(
        data::open_temp(&f.runtime.lock().unwrap(), jid)
            .unwrap()
            .is_some()
    );
    start(&f, &failed, &asr.version, vec![&j.parts[0].id]).await;
    assert_eq!(f.finished(jid).await.voice_text(), "合成输入");
    let result = f
        .cmd(json!({"kind":"attach_voice","jobId":jid}))
        .await
        .unwrap();
    assert_eq!(result["text"], "合成输入");
    let revision: u64 =
        get::<InterviewSession>(&f.runtime.lock().unwrap().conn, "interview_sessions", &sid)
            .unwrap()
            .revision;
    f.cmd(json!({"kind":"confirm_voice","jobId":jid,"partIds":result["partIds"],"expectedRevision":revision,"baseDraft":"原草稿","start":3,"end":3,"preview":"合成输入"}))
        .await
        .unwrap();
    let mut guard = f.runtime.lock().unwrap();
    let mut s: InterviewSession = get(&guard.conn, "interview_sessions", &sid).unwrap();
    assert_eq!(s.draft, "原草稿合成输入");
    assert!(s.turns[0].answer.is_none());
    assert!(reconcile_sent(&guard, &sid, &tid, "未保存回执").is_err());
    let tx = guard.conn.transaction().unwrap();
    sanitize_after_restore(&tx).unwrap();
    assert!(
        !get::<Job>(&tx, "audio_jobs", jid)
            .unwrap()
            .has_temporary_file
    );
    tx.rollback().unwrap();
    let answer = id();
    s.turns[0].answer = Some(crate::interview::Answer {
        id: answer.clone(),
        disposition: "answer".into(),
        text: "编辑过的合成输入".into(),
        saved_at: now(),
    });
    put(&guard.conn, "interview_sessions", &sid, &s).unwrap();
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        let block = std::fs::OpenOptions::new()
            .read(true)
            .share_mode(0)
            .open(guard.dir().join("voice-temp").join(format!("{jid}.wav")))
            .unwrap();
        assert!(reconcile_sent(&guard, &sid, &tid, &answer).is_err());
        let pending = get::<Job>(&guard.conn, "audio_jobs", jid).unwrap();
        assert_eq!(pending.answer_id.as_ref(), Some(&answer));
        assert_eq!(pending.status, "cleanup_pending");
        let old = guard.dir().join("voice-temp").join(format!("{jid}.wav"));
        crate::backup::upgrade(&mut guard).unwrap();
        recover_local(&guard).unwrap();
        assert!(old.exists());
        assert!(data::open_temp(&guard, jid).unwrap().is_none());
        let usage = crate::materials::usage(&guard).unwrap();
        assert!(
            usage["entries"]
                .as_array()
                .unwrap()
                .iter()
                .any(|entry| entry["id"] == jid && entry["status"] == "cleanup_pending")
        );
        drop(block);
        recover_local(&guard).unwrap();
        assert!(!old.exists());
        assert_eq!(
            get::<Job>(&guard.conn, "audio_jobs", jid).unwrap().status,
            "sent"
        );
    }
    recover_local(&guard).unwrap();
    assert!(data::open_temp(&guard, jid).unwrap().is_none());
    assert_eq!(
        get::<Job>(&guard.conn, "audio_jobs", jid)
            .unwrap()
            .answer_id,
        Some(answer.clone())
    );
    reconcile_sent(&guard, &sid, &tid, &answer).unwrap();
    validate_database(&guard.conn).unwrap();
}
