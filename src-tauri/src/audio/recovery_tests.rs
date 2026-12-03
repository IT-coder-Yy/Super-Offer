use super::*;

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn part_task_binding_failure_never_dispatches_an_unbound_request() {
    let f = Fixture::new();
    let server = Server::new(|_, _| reply(json!({"text": "唯一回执"})));
    let asr = f.provider(Purpose::Asr, &server.endpoint);
    let job = f.import(1);
    f.runtime.lock().unwrap().conn.execute_batch(
        "CREATE TEMP TRIGGER cut BEFORE UPDATE ON audio_jobs WHEN json_extract(NEW.data,'$.parts[0].status')='running'
         BEGIN SELECT RAISE(ABORT,'write failed'); END"
    ).unwrap();
    start(&f, &job, &asr.version, vec![&job.parts[0].id]).await;
    let failed = f.finished(&job.id).await;
    assert_eq!(failed.parts[0].status, "pending");
    assert!(failed.parts[0].task_id.is_none());
    {
        let store = f.runtime.lock().unwrap();
        assert!(list::<ModelTask>(&store.conn, "tasks").unwrap().is_empty());
        assert!(server.requests.lock().unwrap().is_empty());
        store.conn.execute_batch("DROP TRIGGER cut").unwrap();
    }
    start(&f, &failed, &asr.version, vec![&job.parts[0].id]).await;
    let done = f.finished(&job.id).await;
    assert_eq!(done.parts[0].body, "唯一回执");
    assert_eq!(server.requests.lock().unwrap().len(), 1);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn old_unbound_asr_is_recovered_only_if_the_segment_is_unambiguous() {
    for seconds in [1, 31] {
        let f = Fixture::new();
        let server = Server::new(|_, _| reply(json!({"text":"旧版回执"})));
        let provider = f.provider(Purpose::Asr, &server.endpoint);
        let mut old = f.import(seconds);
        start(&f, &old, &provider.version, vec![&old.parts[0].id]).await;
        let done = f.finished(&old.id).await;
        let receipt = done.parts[0].task_id.as_ref().unwrap();
        let store = f.runtime.lock().unwrap();
        // 旧版先启动请求，第一次登记分段任务失败，因此只留下模型的成功回执。
        store
            .conn
            .execute("DELETE FROM transcript_versions WHERE job_id=?1", [&old.id])
            .unwrap();
        old.status = "failed".into();
        old.save(&store.conn).unwrap();
        recover_local(&store).unwrap();
        let repaired = get::<Job>(&store.conn, "audio_jobs", &old.id).unwrap();
        recover_local(&store).unwrap();
        assert_eq!(
            get::<Job>(&store.conn, "audio_jobs", &old.id)
                .unwrap()
                .revision,
            repaired.revision
        );
        if seconds == 1 {
            assert_eq!(repaired.status, "completed");
            assert_eq!(repaired.parts[0].task_id.as_ref(), Some(receipt));
            assert_eq!(repaired.parts[0].body, "旧版回执");
        } else {
            assert!(repaired.parts.iter().all(|p| p.task_id.is_none()));
            assert!(
                repaired
                    .error
                    .as_deref()
                    .unwrap()
                    .contains("无法确定所属区段")
            );
            assert_eq!(
                get::<ModelTask>(&store.conn, "tasks", receipt)
                    .unwrap()
                    .content,
                "旧版回执"
            );
        }
        assert!(crate::backup::export(&store, false, false).is_ok());
        assert_eq!(server.requests.lock().unwrap().len(), 1);
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn reads_finish_pending_writes_and_recover_the_existing_asr_receipt() {
    for cut_part in [false, true] {
        let f = Fixture::new();
        let server = Server::new(|_, _| reply(json!({"text": "恢复的分段"})));
        let asr = f.provider(Purpose::Asr, &server.endpoint);
        let job = f.import(1);
        let condition = if cut_part {
            "json_extract(NEW.data,'$.parts[0].status')='completed'"
        } else {
            "json_extract(NEW.data,'$.status')='completed'"
        };
        f.runtime
            .lock()
            .unwrap()
            .conn
            .execute_batch(&format!(
                "CREATE TEMP TRIGGER cut BEFORE UPDATE ON audio_jobs WHEN {condition}
             BEGIN SELECT RAISE(ABORT,'write failed'); END"
            ))
            .unwrap();
        start(&f, &job, &asr.version, vec![&job.parts[0].id]).await;
        tokio::time::timeout(Duration::from_secs(10), async {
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
        assert!(f.host.has_active());
        assert_eq!(
            f.cmd(json!({"kind":"stop","jobId":job.id}))
                .await
                .unwrap_err()
                .code,
            "WRITE_FAILED"
        );
        f.runtime
            .lock()
            .unwrap()
            .conn
            .execute_batch("DROP TRIGGER cut")
            .unwrap();
        let view = f.cmd(json!({"kind":"view","jobId":job.id})).await.unwrap();
        assert_eq!(view["job"]["status"], "completed");
        assert_eq!(view["current"]["segments"][0]["text"], "恢复的分段");
        assert_eq!(view["versions"].as_array().unwrap().len(), 1);
        assert_eq!(
            f.cmd(json!({"kind":"stop","jobId":job.id})).await.unwrap()["status"],
            "completed"
        );
        assert!(!f.host.has_active());
        assert_eq!(server.requests.lock().unwrap().len(), 1);
        assert!(crate::backup::export(&f.runtime.lock().unwrap(), false, false).is_ok());
    }
}

#[tokio::test]
async fn progress_omits_history_bodies_and_old_versions_open_only_for_their_job() {
    let f = Fixture::new();
    let mut job = f.import(1);
    let part = job.parts[0].clone();
    let frames = 30 * 16_000;
    job.parts = (0..240)
        .map(|i| data::Part {
            id: id(),
            start_frame: i * frames,
            frames,
            ..part.clone()
        })
        .collect();
    job.media.as_mut().unwrap().frames = 240 * frames;
    {
        let store = f.runtime.lock().unwrap();
        let tx = store.conn.unchecked_transaction().unwrap();
        for i in 0..240 {
            job.parts[i].body = "音".repeat(100);
            job.parts[i].task_id = Some(id());
            job.parts[i].status = "completed".into();
            data::checkpoint(&tx, &mut job).unwrap();
        }
        job.save(&tx).unwrap();
        tx.commit().unwrap();
    }
    let view = f.cmd(json!({"kind":"view","jobId":job.id})).await.unwrap();
    let bytes = serde_json::to_vec(&view).unwrap().len();
    let versions = view["versions"].as_array().unwrap();
    println!(
        "240 段两小时合成稿，{} 版，进度响应 {bytes} 字节",
        versions.len()
    );
    assert_eq!(versions.len(), 240);
    assert!(
        versions
            .iter()
            .all(|v| v.as_object().unwrap().len() == 1 && v["id"].is_string())
    );
    assert_eq!(view["current"]["segments"].as_array().unwrap().len(), 240);
    assert!(bytes < 1_000_000);
    let first = &versions[0]["id"];
    let original = f
        .cmd(json!({"kind":"version","jobId":job.id,"versionId":first}))
        .await
        .unwrap();
    assert_eq!(original["segments"].as_array().unwrap().len(), 1);
    assert_eq!(original["segments"][0]["text"], "音".repeat(100));
    assert!(
        f.cmd(json!({"kind":"version","jobId":id(),"versionId":first}))
            .await
            .is_err()
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn backup_rejects_completed_historical_parts_without_a_matching_receipt() {
    let f = Fixture::new();
    let server = Server::new(|_, _| reply(json!({"text": "第一版"})));
    let asr = f.provider(Purpose::Asr, &server.endpoint);
    let job = f.import(1);
    start(&f, &job, &asr.version, vec![&job.parts[0].id]).await;
    let done = f.finished(&job.id).await;
    let first = done.current_transcript_version_id.as_ref().unwrap();
    f.cmd(json!({"kind":"correct","jobId":job.id,"expectedRevision":done.revision,"parentId":first,
        "operationId":id(),"segments":[{"id":id(),"source":"user_recollection","speaker":"本人","text":"第二版"}]})).await.unwrap();
    let store = f.runtime.lock().unwrap();
    assert!(crate::backup::export(&store, false, false).is_ok());
    let mut historical: Transcript = get(&store.conn, "transcript_versions", first).unwrap();
    let mut failed: ModelTask = get(
        &store.conn,
        "tasks",
        historical.parts[0].task_id.as_ref().unwrap(),
    )
    .unwrap();
    failed.id = id();
    failed.status = "failed".into();
    put(&store.conn, "tasks", &failed.id, &failed).unwrap();
    let original_part = historical.parts[0].clone();
    for (receipt, text) in [
        (None, "第一版"),
        (Some(failed.id), "第一版"),
        (original_part.task_id, "不匹配的正文"),
    ] {
        historical.parts[0].task_id = receipt;
        historical.parts[0].body = text.into();
        store
            .conn
            .execute(
                "UPDATE transcript_versions SET data=?1 WHERE id=?2",
                params![encode(&historical).unwrap(), first],
            )
            .unwrap();
        assert!(
            validate_database(&store.conn)
                .unwrap_err()
                .message
                .contains("回执不一致")
        );
        assert!(crate::backup::export(&store, false, false).is_err());
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn review_write_retry_uses_the_completed_model_response() {
    let f = Fixture::new();
    let segment = id();
    let raw = json!({"points":[{"kind":"practice","segmentId":segment,"quote":"这句","text":"展开细节。"}]}).to_string();
    let server = Server::new(move |_, _| {
        (
            200,
            format!(
                "data: {}\n\ndata: [DONE]\n\n",
                json!({"choices":[{"delta":{"content":raw}}]})
            ),
            Duration::ZERO,
        )
    });
    let provider = f.provider(Purpose::Chat, &server.endpoint);
    let record = f.cmd(json!({"kind":"manual","title":"恢复复盘回执","link":{},"operationId":id(),
        "segments":[{"id":segment,"speaker":"本人","source":"user_recollection","text":"这句来自手记。"}]})).await.unwrap();
    let job = &record["job"];
    f.runtime.lock().unwrap().conn.execute_batch("CREATE TEMP TRIGGER cut BEFORE INSERT ON audio_reviews BEGIN SELECT RAISE(ABORT,'write failed'); END").unwrap();
    f.cmd(json!({"kind":"review","jobId":job["id"],"expectedRevision":job["revision"],"operationId":id(),
        "providerVersion":provider.version,"transcriptVersionId":job["currentTranscriptVersionId"]})).await.unwrap();
    tokio::time::timeout(Duration::from_secs(10), async {
        while !f
            .host
            .active
            .lock()
            .unwrap()
            .runs
            .get(job["id"].as_str().unwrap())
            .is_some_and(|r| r.finished.is_some())
        {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .unwrap();
    f.runtime
        .lock()
        .unwrap()
        .conn
        .execute_batch("DROP TRIGGER cut")
        .unwrap();
    let view = f
        .cmd(json!({"kind":"view","jobId":job["id"]}))
        .await
        .unwrap();
    assert_eq!(view["job"]["status"], "completed");
    assert_eq!(view["reviews"].as_array().unwrap().len(), 1);
    assert_eq!(view["reviews"][0]["points"][0]["quote"], "这句");
    assert_eq!(server.requests.lock().unwrap().len(), 1);
}
