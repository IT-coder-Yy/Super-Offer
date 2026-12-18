use super::*;

async fn capture(f: &Fixture, session: &str, turn: &str) -> String {
    let j = f
        .cmd(json!({"kind":"begin_voice","sessionId":session,"turnId":turn}))
        .await
        .unwrap();
    let id = j["id"].as_str().unwrap();
    f.cmd(json!({"kind":"voice_chunk","jobId":id,"sequence":0,"sampleRate":16000,"samples":vec![700_i16;1024]})).await.unwrap();
    id.into()
}

#[tokio::test]
async fn local_upgrade_keeps_failed_voice_available_for_retry_but_portable_restore_does_not() {
    let mut f = Fixture::new();
    let srv = Server::new(|i, _| match i {
        0 => (500, "{}".into(), Duration::ZERO),
        _ => reply(json!({"text":"重试成功"})),
    });
    let asr = f.provider(Purpose::Asr, &srv.endpoint);
    let (session, turn) = waiting(&f, f.provider(Purpose::Chat, &srv.endpoint));
    let id = capture(&f, &session, &turn).await;
    f.cmd(json!({"kind":"seal_voice","jobId":id}))
        .await
        .unwrap();
    let job = f.job(&id);
    start(&f, &job, &asr.version, vec![&job.parts[0].id]).await;
    assert_eq!(f.finished(&id).await.status, "failed");
    let previous = f
        .runtime
        .lock()
        .unwrap()
        .dir()
        .join("voice-temp")
        .join(format!("{id}.wav"));
    let original = fs::read(&previous).unwrap();
    {
        let mut store = f.runtime.lock().unwrap();
        #[cfg(feature = "desktop")]
        let voices = voice_hashes(&store.conn, &store.dir()).unwrap();
        store
            .conn
            .execute_batch("DROP TABLE reminders; PRAGMA user_version=3;")
            .unwrap();
        crate::backup::upgrade(&mut store).unwrap();
        f.dataset = store.dataset_id.clone();
        #[cfg(feature = "desktop")]
        {
            let dir = store.dir();
            let file = dir.join("voice-temp").join(format!("{id}.wav"));
            assert_eq!(voices.get(&id), Some(&digest(&original)));
            fs::remove_file(&file).unwrap();
            assert!(crate::backup::validate_candidate(&dir, &voices).is_err());
            let mut damaged = original.clone();
            damaged[44] ^= 1;
            fs::write(&file, damaged).unwrap();
            assert!(crate::backup::validate_candidate(&dir, &voices).is_err());
            fs::write(&file, &original).unwrap();
            crate::backup::validate_candidate(&dir, &voices).unwrap();
        }
        let archive = crate::backup::export(&store, true, true).unwrap();
        let target = tempfile::tempdir().unwrap();
        let mut restored = Store::open(target.path()).unwrap();
        let staged = crate::backup::prepare_path(&restored, Path::new(&archive.path)).unwrap();
        let token = staged.preview.token.clone();
        crate::backup::commit(&mut restored, staged, &token, true, false).unwrap();
        assert!(
            !get::<Job>(&restored.conn, "audio_jobs", &id)
                .unwrap()
                .has_temporary_file
        );
        assert!(data::open_temp(&restored, &id).unwrap().is_none());
    }
    let failed = f.job(&id);
    assert!(failed.has_temporary_file);
    assert_eq!(fs::read(&previous).unwrap(), original);
    start(&f, &failed, &asr.version, vec![&failed.parts[0].id]).await;
    assert_eq!(f.finished(&id).await.voice_text(), "重试成功");
    // 同工作区中单独导入的数据集即便碰巧有同名文件，也不属于这次升级。
    let unrelated = f
        .runtime
        .lock()
        .unwrap()
        .root
        .join("datasets")
        .join(crate::domain::id())
        .join("voice-temp");
    fs::create_dir_all(&unrelated).unwrap();
    let other = unrelated.join(previous.file_name().unwrap());
    fs::write(&other, &original).unwrap();
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        let lock = fs::OpenOptions::new()
            .read(true)
            .share_mode(0)
            .open(&previous)
            .unwrap();
        assert!(
            f.cmd(json!({"kind":"clean_voice","jobId":id,"confirmed":true}))
                .await
                .is_err()
        );
        assert!(f.job(&id).has_temporary_file);
        drop(lock);
    }
    f.cmd(json!({"kind":"clean_voice","jobId":id,"confirmed":true}))
        .await
        .unwrap();
    assert!(!previous.exists());
    assert_eq!(fs::read(other).unwrap(), original);
    assert!(
        data::open_temp(&f.runtime.lock().unwrap(), &id)
            .unwrap()
            .is_none()
    );
}

#[tokio::test]
async fn aborted_upgrade_drops_partial_voice_copies() {
    let f = Fixture::new();
    let (sid, tid) = question(&f);
    let a = capture(&f, &sid, &tid).await;
    f.cmd(json!({"kind":"seal_voice","jobId":a})).await.unwrap();
    let b = capture(&f, &sid, &tid).await;
    f.cmd(json!({"kind":"seal_voice","jobId":b})).await.unwrap();
    let store = f.runtime.lock().unwrap();
    let voices = voice_hashes(&store.conn, &store.dir()).unwrap();
    let archive = crate::backup::export(&store, true, true).unwrap();
    let prepared = crate::backup::prepare_path(&store, Path::new(&archive.path)).unwrap();
    fs::remove_file(store.dir().join("voice-temp").join(format!("{b}.wav"))).unwrap();
    let namespace = Some(store.credential_namespace.clone());
    assert!(crate::backup::stage(&store, prepared, namespace, Some(&voices)).is_err());
    assert_eq!(
        fs::read_dir(store.root.join("datasets")).unwrap().count(),
        1
    );
    assert!(data::open_temp(&store, &a).unwrap().is_some());
}

#[cfg(feature = "desktop")]
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn upgrade_after_saved_answer_keeps_retry_and_restores_local_cleanup() {
    let f = Fixture::new();
    let srv = Server::new(|_, _| reply(json!({"text":"合成回答"})));
    let asr = f.provider(Purpose::Asr, &srv.endpoint);
    let (sid, tid) = question(&f);
    let sent = capture(&f, &sid, &tid).await;
    f.cmd(json!({"kind":"seal_voice","jobId":sent}))
        .await
        .unwrap();
    let job = f.job(&sent);
    start(&f, &job, &asr.version, vec![&job.parts[0].id]).await;
    assert_eq!(f.finished(&sent).await.voice_text(), "合成回答");
    f.cmd(insertion(&f, &sent, &sid).await).await.unwrap();
    let (other, turn) = question(&f);
    let retry = capture(&f, &other, &turn).await;
    f.cmd(json!({"kind":"seal_voice","jobId":retry}))
        .await
        .unwrap();
    let store = f.runtime.lock().unwrap();
    let root = store.root.clone();
    let wav = |job: &str| store.dir().join("voice-temp").join(format!("{job}.wav"));
    // 模拟回答刚落库，尚未来得及登记清理任务。
    let mut session: InterviewSession = get(&store.conn, "interview_sessions", &sid).unwrap();
    session.turns[0].answer = Some(crate::interview::Answer {
        id: id(),
        disposition: "answer".into(),
        text: session.draft.clone(),
        saved_at: now(),
    });
    crate::store::put(&store.conn, "interview_sessions", &sid, &session).unwrap();
    let mut update = crate::updates::prepare_test_upgrade(&store).unwrap();
    update.validate(&root, false).unwrap();
    let answered = wav(&sent);
    let original = wav(&retry);
    let bytes = fs::read(&original).unwrap();
    drop(store);
    drop(f.runtime);
    crate::store::atomic_write(&root.join("active"), update.candidate.as_bytes()).unwrap();
    drop(Store::open(&root).unwrap());
    assert!(!answered.exists());
    update.validate(&root, true).unwrap();
    assert_eq!(fs::read(original).unwrap(), bytes);
    // 若另行从升级前备份恢复，仍能补清同一工作区中被占用过的文件。
    fs::write(&answered, b"pending").unwrap();
    update.restore_backup(&root, true).unwrap();
    crate::store::atomic_write(&root.join("active"), update.previous.as_bytes()).unwrap();
    let restored = Store::open(&root).unwrap();
    assert_eq!(
        get::<Job>(&restored.conn, "audio_jobs", &sent)
            .unwrap()
            .status,
        "sent"
    );
    assert!(!answered.exists());
}

#[tokio::test]
async fn retry_voice_seal_after_database_error_keeps_every_frame() {
    let f = Fixture::new();
    let (sid, tid) = waiting(&f, f.provider(Purpose::Chat, "http://127.0.0.1:25001"));
    let job = capture(&f, &sid, &tid).await;
    let seal = json!({"kind":"seal_voice","jobId":job});
    f.runtime.lock().unwrap().conn.execute_batch("CREATE TEMP TRIGGER cut BEFORE UPDATE ON audio_jobs WHEN json_extract(NEW.data,'$.status')='ready' BEGIN SELECT RAISE(ABORT,'test IO'); END;").unwrap();
    assert!(f.cmd(seal.clone()).await.is_err());
    assert!(!f.host.has_active());
    assert_eq!(f.job(&job).status, "interrupted");
    f.runtime
        .lock()
        .unwrap()
        .conn
        .execute_batch("DROP TRIGGER cut")
        .unwrap();
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        let wav = f
            .runtime
            .lock()
            .unwrap()
            .dir()
            .join("voice-temp")
            .join(format!("{job}.wav"));
        let lock = std::fs::OpenOptions::new()
            .read(true)
            .share_mode(0)
            .open(wav)
            .unwrap();
        assert!(f.cmd(seal.clone()).await.is_err());
        assert_eq!(f.job(&job).status, "interrupted");
        drop(lock);
    }
    assert_eq!(f.cmd(seal.clone()).await.unwrap()["media"]["frames"], 1024);
    assert_eq!(
        f.cmd(seal).await.unwrap()["parts"]
            .as_array()
            .unwrap()
            .len(),
        1
    );
    let file = data::open_temp(&f.runtime.lock().unwrap(), &job)
        .unwrap()
        .unwrap();
    let pcm: Vec<_> = hound::WavReader::new(file)
        .unwrap()
        .samples::<i16>()
        .map(|s| s.unwrap())
        .collect();
    assert_eq!(pcm, vec![700; 1024]);
}

#[tokio::test]
async fn all_seal_writes_failed_can_retry_from_turn_without_releasing_another_capture() {
    let f = Fixture::new();
    let cfg = f.provider(Purpose::Chat, "http://127.0.0.1:25001");
    let (sid, tid) = waiting(&f, cfg.clone());
    let job = capture(&f, &sid, &tid).await;
    f.runtime.lock().unwrap().conn.execute_batch("CREATE TEMP TRIGGER cut BEFORE UPDATE ON audio_jobs BEGIN SELECT RAISE(ABORT,'test IO'); END;").unwrap();
    let seal = json!({"kind":"seal_voice","jobId":job});
    assert!(f.cmd(seal.clone()).await.is_err());
    assert_eq!(f.job(&job).status, "recording");
    f.runtime
        .lock()
        .unwrap()
        .conn
        .execute_batch("DROP TRIGGER cut")
        .unwrap();
    let (sid2, tid2) = waiting(&f, cfg);
    let other = f
        .cmd(json!({"kind":"begin_voice","sessionId":sid2,"turnId":tid2}))
        .await
        .unwrap();
    let rows = f
        .cmd(json!({"kind":"voice_list","sessionId":sid,"turnId":tid}))
        .await
        .unwrap();
    assert_eq!(rows["jobs"][0]["status"], "interrupted");
    assert_eq!(f.cmd(seal).await.unwrap()["media"]["frames"], 1024);
    assert!(f.host.microphone_requested());
    let active = f
        .cmd(json!({"kind":"voice_list","sessionId":sid2,"turnId":tid2}))
        .await
        .unwrap();
    assert_eq!(active["jobs"][0]["status"], "recording");
    f.cmd(json!({"kind":"cancel_voice","jobId":other["id"]}))
        .await
        .unwrap();
}

#[tokio::test]
async fn host_fault_first_seal_read_leaves_original_turn_recoverable() {
    for discard in [false, true] {
        let f = Fixture::new();
        let (session, turn) = question(&f);
        let job = capture(&f, &session, &turn).await;
        f.runtime.lock().unwrap().conn.execute_batch(
            "CREATE TEMP VIEW audio_jobs AS SELECT id, asset_id, abs(-9223372036854775808) AS data FROM main.audio_jobs"
        ).unwrap();
        let seal = json!({"kind":"seal_voice","jobId":job});
        assert_eq!(f.cmd(seal.clone()).await.unwrap_err().code, "WRITE_FAILED");
        f.runtime
            .lock()
            .unwrap()
            .conn
            .execute_batch("DROP VIEW temp.audio_jobs")
            .unwrap();
        let listed = f
            .cmd(json!({"kind":"voice_list","sessionId":session,"turnId":turn}))
            .await
            .unwrap();
        println!(
            "10 首次读取失败后，原题的作业状态={}，宿主占用={}",
            listed["jobs"][0]["status"],
            f.host.has_active()
        );
        assert_eq!(listed["jobs"][0]["status"], "interrupted");
        assert!(!f.host.has_active());
        #[cfg(feature = "desktop")]
        if !discard {
            let store = f.runtime.lock().unwrap();
            let mut upgrade = crate::updates::prepare_test_upgrade(&store).unwrap();
            upgrade.validate(&store.root, true).unwrap();
            upgrade.validate(&store.root, false).unwrap();
            let wav = |dir: &Path| dir.join("voice-temp").join(format!("{job}.wav"));
            let staged = wav(&store.root.join("datasets").join(&upgrade.candidate));
            let original = wav(&store.dir());
            let bytes = fs::read(&original).unwrap();
            assert_eq!(fs::read(&staged).unwrap(), bytes);
            // 旧宿主漏记未封存录音时，必须两份内容相同才能接手。
            assert!(upgrade.voices.remove(&job).is_some());
            upgrade.validate(&store.root, false).unwrap();
            fs::remove_file(&original).unwrap();
            assert!(upgrade.validate(&store.root, true).is_err());
            fs::write(&original, &bytes).unwrap();
            upgrade.validate(&store.root, true).unwrap();
            let mut changed = bytes.clone();
            changed[100] ^= 1;
            fs::write(&staged, changed).unwrap();
            assert!(upgrade.validate(&store.root, false).is_err());
            fs::write(staged, bytes).unwrap();
        }
        let other = f
            .cmd(json!({"kind":"begin_voice","sessionId":session,"turnId":turn}))
            .await
            .unwrap();
        if discard {
            assert_eq!(
                f.cmd(json!({"kind":"cancel_voice","jobId":job}))
                    .await
                    .unwrap()["status"],
                "discarded"
            );
            assert!(
                data::open_temp(&f.runtime.lock().unwrap(), &job)
                    .unwrap()
                    .is_none()
            );
        } else {
            assert_eq!(f.cmd(seal).await.unwrap()["media"]["frames"], 1024);
            let file = data::open_temp(&f.runtime.lock().unwrap(), &job)
                .unwrap()
                .unwrap();
            let pcm = hound::WavReader::new(file)
                .unwrap()
                .samples::<i16>()
                .collect::<std::result::Result<Vec<_>, _>>()
                .unwrap();
            assert_eq!(pcm, vec![700; 1024]);
        }
        assert!(f.host.microphone_requested());
        println!(
            "10 {}；同题另一条录音仍在采集",
            if discard {
                "明确丢弃后临时 WAV 已移除"
            } else {
                "重新封存后 1024 帧逐个相同"
            }
        );
        f.cmd(json!({"kind":"cancel_voice","jobId":other["id"]}))
            .await
            .unwrap();
    }
}

fn interview(f: &Fixture, command: Value) -> Result<Value> {
    crate::interview::InterviewHost::new().handle(
        &f.runtime,
        &f.dataset,
        serde_json::from_value(command).unwrap(),
    )
}

fn question(f: &Fixture) -> (String, String) {
    let question: String = f
        .runtime
        .lock()
        .unwrap()
        .conn
        .query_row(
            "SELECT id FROM question_versions WHERE question_id='cs-01'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    let created = interview(f, json!({"kind":"create","operationId":id(),"sources":[],"contribution":"","role":"AI Agent",
        "stage":"intern","focus":"","mode":"practice","questionCount":1,"practiceOrigin":{"questionVersionId":question}})).unwrap();
    (
        created["session"]["id"].as_str().unwrap().into(),
        created["session"]["turns"][0]["id"]
            .as_str()
            .unwrap()
            .into(),
    )
}

async fn insertion(f: &Fixture, job: &str, session: &str) -> Value {
    let preview = f
        .cmd(json!({"kind":"attach_voice","jobId":job}))
        .await
        .unwrap();
    let s: InterviewSession = get(
        &f.runtime.lock().unwrap().conn,
        "interview_sessions",
        session,
    )
    .unwrap();
    let caret = s.draft.encode_utf16().count();
    json!({"kind":"confirm_voice","jobId":job,"partIds":preview["partIds"],"expectedRevision":s.revision,"baseDraft":s.draft,"start":caret,"end":caret,"preview":preview["text"]})
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn atomic_draft_and_parts_survive_a_failed_write_retries_and_copy_cleanup() {
    let f = Fixture::new();
    let server = Server::new(|i, _| match i {
        0 => reply(json!({"text":"第一段"})),
        1 => (500, "{}".into(), Duration::ZERO),
        _ => reply(json!({"text":"第二段"})),
    });
    let asr = f.provider(Purpose::Asr, &server.endpoint);
    let (sid, tid) = question(&f);
    let j = capture(&f, &sid, &tid).await;
    // 额外送入 30 秒采样，让宿主切出一整段和尾段。
    let mut remaining = 30 * 16000;
    let mut sequence = 1;
    while remaining > 0 {
        let n = 8192.min(remaining);
        f.cmd(json!({"kind":"voice_chunk","jobId":j,"sampleRate":16000,"sequence":sequence,"samples":vec![500_i16;n]})).await.unwrap();
        remaining -= n;
        sequence += 1;
    }
    let job: Job =
        serde_json::from_value(f.cmd(json!({"kind":"seal_voice","jobId":j})).await.unwrap())
            .unwrap();
    assert_eq!(job.parts.len(), 2);
    start(
        &f,
        &job,
        &asr.version,
        job.parts.iter().map(|p| &p.id).collect(),
    )
    .await;
    let partial = f.finished(&j).await;
    assert_eq!(partial.parts[1].status, "failed");
    let cmd = insertion(&f, &j, &sid).await;
    f.runtime.lock().unwrap().conn.execute_batch("CREATE TEMP TRIGGER cut BEFORE UPDATE ON audio_jobs WHEN json_extract(NEW.data,'$.inserted')=1 BEGIN SELECT RAISE(ABORT,'test IO'); END;").unwrap();
    assert!(f.cmd(cmd.clone()).await.is_err());
    assert!(!f.job(&j).inserted);
    assert_eq!(
        interview(&f, json!({"kind":"get","sessionId":sid})).unwrap()["session"]["draft"],
        ""
    );
    f.runtime
        .lock()
        .unwrap()
        .conn
        .execute_batch("DROP TRIGGER cut")
        .unwrap();
    for _ in 0..2 {
        assert_eq!(
            f.cmd(cmd.clone()).await.unwrap()["session"]["draft"],
            "第一段"
        );
    }
    let now = f.job(&j);
    start(&f, &now, &asr.version, vec![&now.parts[1].id]).await;
    let completed = f.finished(&j).await;
    assert_eq!(completed.parts[1].body, "第二段");
    // 旧版的第二段回执已落盘，但作业仍只知道整次录音曾插入过。
    {
        let store = f.runtime.lock().unwrap();
        let mut legacy = serde_json::to_value(&now).unwrap();
        legacy.as_object_mut().unwrap().remove("insertedPartIds");
        legacy["status"] = json!("running");
        legacy["parts"][1]["status"] = json!("running");
        legacy["parts"][1]["taskId"] = json!(completed.parts[1].task_id);
        store
            .conn
            .execute(
                "UPDATE audio_jobs SET data=?1 WHERE id=?2",
                params![legacy.to_string(), j],
            )
            .unwrap();
        recover_local(&store).unwrap();
        let repaired: Job = get(&store.conn, "audio_jobs", &j).unwrap();
        assert_eq!(
            repaired.inserted_part_ids,
            Some(vec![now.parts[0].id.clone()])
        );
        assert_eq!(repaired.pending_text()[0].body, "第二段");
        assert_eq!(
            get::<InterviewSession>(&store.conn, "interview_sessions", &sid)
                .unwrap()
                .draft,
            "第一段"
        );
    }
    let cleaned = f
        .cmd(json!({"kind":"clean_voice","jobId":j,"confirmed":true}))
        .await
        .unwrap();
    assert_eq!(cleaned["hasTemporaryFile"], false);
    assert!(
        data::open_temp(&f.runtime.lock().unwrap(), &j)
            .unwrap()
            .is_none()
    );
    let list = f
        .cmd(json!({"kind":"voice_list","sessionId":sid,"turnId":tid}))
        .await
        .unwrap();
    assert_eq!(list["jobs"][0]["id"], j);
    let cmd = insertion(&f, &j, &sid).await;
    assert_eq!(cmd["preview"], "第二段");
    assert_eq!(
        f.cmd(cmd).await.unwrap()["session"]["draft"],
        "第一段第二段"
    );
    let Fixture { _dir, runtime, .. } = f;
    let root = runtime.lock().unwrap().root.clone();
    drop(runtime);
    let db = Store::open(root).unwrap();
    assert_eq!(
        get::<InterviewSession>(&db.conn, "interview_sessions", &sid)
            .unwrap()
            .draft,
        "第一段第二段"
    );
    assert_eq!(
        get::<Job>(&db.conn, "audio_jobs", &j)
            .unwrap()
            .inserted_part_ids
            .unwrap()
            .len(),
        2
    );
    validate_database(&db.conn).unwrap();
    assert_eq!(server.requests.lock().unwrap().len(), 3);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn retrying_an_inserted_segment_offers_only_changed_text_and_keeps_user_edits() {
    for (second, last, adopt_second, edit) in [
        ("甲", None, false, true),
        ("乙", None, true, true),
        ("乙", Some("甲"), false, false),
        ("乙", Some("甲"), false, true),
        ("乙", Some("甲"), true, true),
        ("乙", Some("乙"), true, true),
    ] {
        let dir = tempfile::tempdir().unwrap();
        let store = Store::open(dir.path().join("store")).unwrap();
        let dataset = store.dataset_id.clone();
        let (ready, wait_ready) = std::sync::mpsc::channel();
        let (resume, wait_resume) = std::sync::mpsc::channel();
        let wait_resume = Mutex::new(wait_resume);
        let held = Mutex::new(std::collections::HashSet::new());
        let stops = if last.is_some() { 2 } else { 1 };
        let runtime = Runtime::new(
            store,
            Arc::new(LocalVault),
            Arc::new(move |task| {
                if task.status == "running" && !task.content.is_empty() {
                    let mut seen = held.lock().unwrap();
                    if seen.len() < stops && seen.insert(task.id.clone()) {
                        drop(seen);
                        ready.send(task.content.clone()).unwrap();
                        wait_resume
                            .lock()
                            .unwrap()
                            .recv_timeout(Duration::from_secs(10))
                            .unwrap();
                    }
                }
            }),
        );
        let f = Fixture {
            _dir: dir,
            runtime,
            dataset,
            host: AudioHost::default(),
        };
        let replies = ["甲", second, last.unwrap_or("")];
        let srv = Server::new(move |i, _| reply(json!({"text":replies[i]})));
        let asr = f.provider(Purpose::Asr, &srv.endpoint);
        let (session, turn) = question(&f);
        let j = capture(&f, &session, &turn).await;
        f.cmd(json!({"kind":"seal_voice","jobId":j})).await.unwrap();
        let mut draft = String::new();
        for (i, &body) in replies.iter().take(stops + 1).enumerate() {
            let previous = f.job(&j);
            start(&f, &previous, &asr.version, vec![&previous.parts[0].id]).await;
            if i < stops {
                assert_eq!(
                    wait_ready.recv_timeout(Duration::from_secs(10)).unwrap(),
                    body
                );
                let stopped = f.cmd(json!({"kind":"stop","jobId":j})).await.unwrap();
                resume.send(()).unwrap();
                assert_eq!(stopped["parts"][0]["status"], "cancelled");
            } else {
                f.finished(&j).await;
            }
            let stored = f.job(&j);
            assert_eq!(stored.parts[0].body, body);
            let view = interview(&f, json!({"kind":"get","sessionId":session})).unwrap();
            assert_eq!(view["session"]["draft"], draft);
            let preview = f
                .cmd(json!({"kind":"attach_voice","jobId":j}))
                .await
                .unwrap();
            let needs_insert = match i {
                0 => true,
                1 => second != "甲",
                _ => body != if adopt_second { second } else { "甲" },
            };
            assert_eq!(preview["text"], if needs_insert { body } else { "" });
            if i == stops {
                let db = f.runtime.lock().unwrap();
                let saved: InterviewSession =
                    get(&db.conn, "interview_sessions", &session).unwrap();
                assert_eq!(
                    data::require_voice_decision(&db.conn, &saved, true).is_err(),
                    needs_insert
                );
            }
            if needs_insert && (i != 1 || adopt_second) {
                let cmd = insertion(&f, &j, &session).await;
                draft.push_str(body);
                for _ in 0..2 {
                    assert_eq!(f.cmd(cmd.clone()).await.unwrap()["session"]["draft"], draft);
                }
            }
            if i == 0 && edit {
                let view = interview(&f, json!({"kind":"get","sessionId":session})).unwrap();
                draft = "手动修改。".into();
                interview(&f,json!({"kind":"save_draft","sessionId":session,"expectedRevision":view["session"]["revision"],"operationId":id(),"text":draft})).unwrap();
            }
            if i == 1 && last.is_some() && !adopt_second {
                let db = f.runtime.lock().unwrap();
                let archive = crate::backup::export(&db, false, false).unwrap();
                let target = tempfile::tempdir().unwrap();
                let mut restored = Store::open(target.path()).unwrap();
                let staged =
                    crate::backup::prepare_path(&restored, Path::new(&archive.path)).unwrap();
                let token = staged.preview.token.clone();
                crate::backup::commit(&mut restored, staged, &token, true, false).unwrap();
                assert_eq!(
                    get::<Job>(&restored.conn, "audio_jobs", &j).unwrap().parts,
                    stored.parts
                );
                assert_eq!(
                    get::<InterviewSession>(&restored.conn, "interview_sessions", &session)
                        .unwrap()
                        .draft,
                    draft
                );
            }
        }
        assert_eq!(srv.requests.lock().unwrap().len(), stops + 1);
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn restored_voice_binds_to_sent_answer_and_pending_capture_protects_current_turn() {
    let f = Fixture::new();
    let server = Server::new(|_, _| reply(json!({"text":"恢复后的语音"})));
    let asr = f.provider(Purpose::Asr, &server.endpoint);
    f.provider(Purpose::Chat, &server.endpoint);
    let (sid, tid) = question(&f);
    let j = capture(&f, &sid, &tid).await;
    let s: InterviewSession =
        get(&f.runtime.lock().unwrap().conn, "interview_sessions", &sid).unwrap();
    for kind in ["answer", "skip", "dont_know", "reveal", "finish"] {
        let command = if matches!(kind, "answer" | "skip" | "dont_know") {
            json!({"kind":"answer","sessionId":sid,"expectedRevision":s.revision,"operationId":id(),"disposition":kind,"text":if kind=="answer" {"已有文字"} else {""}})
        } else {
            json!({"kind":kind,"sessionId":sid,"expectedRevision":s.revision})
        };
        assert_eq!(interview(&f, command).unwrap_err().code, "VOICE_PENDING");
    }
    assert!(
        get::<InterviewSession>(&f.runtime.lock().unwrap().conn, "interview_sessions", &sid)
            .unwrap()
            .turns[0]
            .answer
            .is_none()
    );
    let job: Job =
        serde_json::from_value(f.cmd(json!({"kind":"seal_voice","jobId":j})).await.unwrap())
            .unwrap();
    start(&f, &job, &asr.version, vec![&job.parts[0].id]).await;
    assert_eq!(f.finished(&j).await.voice_text(), "恢复后的语音");
    let archive = crate::backup::export(&f.runtime.lock().unwrap(), false, false).unwrap();
    let restored = Fixture::new();
    {
        let mut store = restored.runtime.lock().unwrap();
        let preview = crate::backup::prepare_path(&store, Path::new(&archive.path)).unwrap();
        let token = preview.preview.token.clone();
        crate::backup::commit(&mut store, preview, &token, true, false).unwrap();
    }
    let dataset = restored.runtime.lock().unwrap().dataset_id.clone();
    let restored = Fixture {
        dataset,
        ..restored
    };
    let s: InterviewSession = get(
        &restored.runtime.lock().unwrap().conn,
        "interview_sessions",
        &sid,
    )
    .unwrap();
    interview(&restored,json!({"kind":"confirm_context","sessionId":sid,"confirmed":true,"expectedRevision":s.revision})).unwrap();
    let cmd = insertion(&restored, &j, &sid).await;
    let view = restored.cmd(cmd).await.unwrap();
    let other = capture(&restored, &sid, &tid).await;
    restored
        .cmd(json!({"kind":"cancel_voice","jobId":other}))
        .await
        .unwrap();
    assert_eq!(restored.job(&other).status, "discarded");
    assert!(
        data::open_temp(&restored.runtime.lock().unwrap(), &other)
            .unwrap()
            .is_none()
    );
    let answer = id();
    let saved = interview(
        &restored,
        json!({"kind":"answer","sessionId":sid,"expectedRevision":view["session"]["revision"],
        "operationId":answer,"text":"编辑后的语音","disposition":"answer"}),
    )
    .unwrap();
    assert_eq!(saved["session"]["turns"][0]["answer"]["id"], answer);
    assert_eq!(
        saved["session"]["turns"][0]["answer"]["text"],
        "编辑后的语音"
    );
    let sent = restored.job(&j);
    assert_eq!(sent.answer_id.as_deref(), Some(answer.as_str()));
    assert_eq!(sent.status, "sent");
    assert!(!sent.has_temporary_file);
}
