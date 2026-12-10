use super::*;

async fn wait_for_state(mut predicate: impl FnMut() -> bool) {
    tokio::time::timeout(Duration::from_secs(8), async {
        while !predicate() {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .expect("未到达受控故障点");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 3)]
async fn stop_model_write_failure_freezes_partial_text_until_view_can_finish() {
    for (read_failure, early_reply) in [(false, false), (false, true), (true, true)] {
        let f = Fixture::new();
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let endpoint = format!("http://{}", listener.local_addr().unwrap());
        let (received, first_request) = std::sync::mpsc::channel();
        let (release, hold) = std::sync::mpsc::channel();
        let (replied, closed) = std::sync::mpsc::channel();
        let (finish, check_count) = std::sync::mpsc::channel();
        let server = thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            read_request(&mut stream).unwrap();
            received.send(()).unwrap();
            hold.recv_timeout(Duration::from_secs(8)).unwrap();
            stream
                .set_read_timeout(Some(Duration::from_millis(500)))
                .unwrap();
            let disconnected = match stream.read(&mut [0; 1]) {
                Ok(0) => true,
                Err(e) => matches!(
                    e.kind(),
                    std::io::ErrorKind::ConnectionReset | std::io::ErrorKind::ConnectionAborted
                ),
                _ => false,
            };
            let late = json!({"text":"停止之后到达"}).to_string();
            let _ = write!(
                stream,
                "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{late}",
                late.len()
            );
            replied.send(disconnected).unwrap();
            drop(stream);
            let _ = check_count.recv_timeout(Duration::from_secs(8));
            listener.set_nonblocking(true).unwrap();
            1 + std::iter::from_fn(|| listener.accept().ok()).count()
        });
        let cfg = f.provider(Purpose::Asr, &endpoint);
        let job = f.import(31);
        start(
            &f,
            &job,
            &cfg.version,
            job.parts.iter().map(|p| &p.id).collect(),
        )
        .await;
        first_request.recv_timeout(Duration::from_secs(8)).unwrap();
        let id = f.job(&job.id).parts[0].task_id.clone().unwrap();
        let task: ModelTask = get(&f.runtime.lock().unwrap().conn, "tasks", &id).unwrap();
        assert!(
            f.runtime
                .change_task(&task, |t| t.content = "停止前已收".into())
                .unwrap()
        );
        let other_dataset = crate::domain::id();
        assert_eq!(
            f.runtime
                .cancel_context(&other_dataset, &task.context_id)
                .unwrap_err()
                .code,
            "STALE_TASK"
        );
        f.runtime
            .cancel_context(&f.dataset, "audio:other:previous")
            .unwrap();
        let (inject, restore) = if read_failure {
            (
                "CREATE TEMP VIEW tasks AS SELECT id,abs(-9223372036854775808) data FROM main.tasks",
                "DROP VIEW temp.tasks",
            )
        } else {
            (
                "CREATE TEMP TRIGGER cut_cancel BEFORE UPDATE ON tasks WHEN json_extract(NEW.data,'$.status')='cancelled' BEGIN SELECT RAISE(ABORT,'test write'); END",
                "DROP TRIGGER cut_cancel",
            )
        };
        f.runtime
            .lock()
            .unwrap()
            .conn
            .execute_batch(inject)
            .unwrap();
        let stop = f
            .cmd(json!({"kind":"stop","jobId":job.id}))
            .await
            .unwrap_err();
        assert_eq!(stop.code, "WRITE_FAILED");
        let accepted_late = f
            .runtime
            .change_task(&task, |t| t.content.push_str("迟到"))
            .unwrap();
        let mut disconnected = None;
        if early_reply {
            release.send(()).unwrap();
            disconnected = Some(closed.recv_timeout(Duration::from_secs(3)).unwrap());
        }
        f.runtime
            .store
            .lock()
            .unwrap()
            .conn
            .execute_batch(restore)
            .unwrap();
        let mut view = Value::Null;
        for _ in 0..5 {
            view = f.cmd(json!({"kind":"view","jobId":job.id})).await.unwrap();
            if view["job"]["status"] == "cancelled" {
                break;
            }
            tokio::time::sleep(Duration::from_millis(40)).await;
        }
        let stored: ModelTask = get(&f.runtime.store.lock().unwrap().conn, "tasks", &id).unwrap();
        if !early_reply {
            release.send(()).unwrap();
            disconnected = Some(closed.recv_timeout(Duration::from_secs(3)).unwrap());
        }
        finish.send(()).unwrap();
        let calls = server.join().unwrap();
        println!(
            "读取任务号失败={read_failure}，故障期回包={early_reply}，连接已关闭={disconnected:?}，迟到写入={accepted_late}，任务={}，作业={}，文字={:?}，服务实收={calls}",
            stored.status, view["job"]["status"], stored.content
        );
        assert_eq!(disconnected, Some(true));
        assert!(!accepted_late);
        assert_eq!(stored.status, "cancelled");
        assert_eq!(stored.content, "停止前已收");
        assert_eq!(view["job"]["status"], "cancelled");
        assert_eq!(view["job"]["parts"][0]["status"], "cancelled");
        assert_eq!(view["job"]["parts"][1]["status"], "pending");
        assert_eq!(view["current"]["segments"][0]["text"], "停止前已收");
        assert_eq!(view["versions"].as_array().unwrap().len(), 1);
        assert_eq!(calls, 1);
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 3)]
async fn stop_from_tasks_makes_one_checkpoint_and_keeps_voice_or_review() {
    for kind in ["file", "voice", "review"] {
        let f = Fixture::new();
        let (release, hold) = std::sync::mpsc::channel();
        let server = Server::new(move |_, _| {
            let _ = hold.recv_timeout(Duration::from_secs(8));
            reply(json!({"text":"迟到"}))
        });
        let asr = f.provider(Purpose::Asr, &server.endpoint);
        let chat = f.provider(Purpose::Chat, &server.endpoint);
        let job: Job = match kind {
            "voice" => {
                let (session, turn) = waiting(&f, chat.clone());
                let j = f
                    .cmd(json!({"kind":"begin_voice","sessionId":session,"turnId":turn}))
                    .await
                    .unwrap();
                f.cmd(json!({"kind":"voice_chunk","jobId":j["id"],"sequence":0,"sampleRate":16000,"samples":vec![100_i16;1024]})).await.unwrap();
                serde_json::from_value(
                    f.cmd(json!({"kind":"seal_voice","jobId":j["id"]}))
                        .await
                        .unwrap(),
                )
                .unwrap()
            }
            "review" => {
                let v = f.cmd(json!({"kind":"manual","title":"复盘停止","link":{},"operationId":id(),
                    "segments":[{"id":id(),"speaker":"本人","source":"user_recollection","text":"手记原文"}]})).await.unwrap();
                serde_json::from_value(v["job"].clone()).unwrap()
            }
            _ => f.import(1),
        };
        if kind == "review" {
            f.cmd(json!({"kind":"review","jobId":job.id,"expectedRevision":job.revision,"operationId":id(),
                "providerVersion":chat.version,"transcriptVersionId":job.current_transcript_version_id})).await.unwrap();
        } else {
            start(&f, &job, &asr.version, vec![&job.parts[0].id]).await;
        }
        wait_for_state(|| !server.requests.lock().unwrap().is_empty()).await;
        let task = list::<ModelTask>(&f.runtime.lock().unwrap().conn, "tasks")
            .unwrap()
            .remove(0);
        assert!(
            f.runtime
                .change_task(&task, |t| t.content = "停止前已收".into())
                .unwrap()
        );
        f.runtime.cancel(&f.dataset, &task.id).unwrap();
        release.send(()).unwrap();
        let stopped = f.finished(&job.id).await;
        let view = f.cmd(json!({"kind":"view","jobId":job.id})).await.unwrap();
        f.runtime.cancel(&f.dataset, &task.id).unwrap();
        f.cmd(json!({"kind":"stop","jobId":job.id})).await.unwrap();
        assert_eq!(
            f.cmd(json!({"kind":"view","jobId":job.id})).await.unwrap(),
            view
        );
        let count = view["versions"].as_array().unwrap().len();
        println!(
            "任务与用量停止 {kind}：作业={}，稿数={count}，服务实收={}",
            stopped.status,
            server.requests.lock().unwrap().len()
        );
        assert_eq!(stopped.status, "cancelled");
        assert_eq!(server.requests.lock().unwrap().len(), 1);
        assert!(view["reviews"].as_array().unwrap().is_empty());
        if kind == "review" {
            assert_eq!(
                view["current"]["id"],
                job.current_transcript_version_id.unwrap()
            );
            assert_eq!(view["current"]["segments"][0]["text"], "手记原文");
        } else {
            assert_eq!(stopped.parts[0].status, "cancelled");
            assert_eq!(stopped.parts[0].body, "停止前已收");
        }
        if kind == "voice" {
            assert!(
                data::open_temp(&f.runtime.lock().unwrap(), &job.id)
                    .unwrap()
                    .is_some()
            );
            assert_eq!(count, 0);
        } else {
            assert_eq!(count, 1);
        }
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 3)]
async fn stop_at_completed_part_preserves_exactly_its_one_checkpoint() {
    for (boundary, read_failure) in [
        (Boundary::PartReceived(1), false),
        (Boundary::PartReceived(1), true),
        (Boundary::BeforePart(2), false),
    ] {
        let mut f = Fixture::new();
        let (arrived, ready) = std::sync::mpsc::channel();
        let (release, hold) = std::sync::mpsc::channel();
        let hold = Mutex::new(hold);
        f.host.boundary = Some(Arc::new(move |at| {
            if at == boundary {
                arrived.send(()).unwrap();
                hold.lock()
                    .unwrap()
                    .recv_timeout(Duration::from_secs(8))
                    .unwrap();
            }
        }));
        let server = Server::new(|_, _| reply(json!({"text":"第一片完整回执"})));
        let cfg = f.provider(Purpose::Asr, &server.endpoint);
        let job = f.import(31);
        start(
            &f,
            &job,
            &cfg.version,
            job.parts.iter().map(|p| &p.id).collect(),
        )
        .await;
        ready.recv_timeout(Duration::from_secs(8)).unwrap();
        let stop = json!({"kind":"stop","jobId":job.id});
        if read_failure {
            f.runtime.lock().unwrap().conn.execute_batch("CREATE TEMP VIEW tasks AS SELECT id,abs(-9223372036854775808) data FROM main.tasks").unwrap();
            assert_eq!(f.cmd(stop.clone()).await.unwrap_err().code, "WRITE_FAILED");
            f.runtime
                .store
                .lock()
                .unwrap()
                .conn
                .execute_batch("DROP VIEW temp.tasks")
                .unwrap();
            let recovered = f.cmd(json!({"kind":"view","jobId":job.id})).await.unwrap();
            assert_eq!(recovered["job"]["status"], "cancelled");
        } else {
            f.cmd(stop.clone()).await.unwrap();
        }
        release.send(()).unwrap();
        f.cmd(stop).await.unwrap();
        let view = f.cmd(json!({"kind":"view","jobId":job.id})).await.unwrap();
        assert_eq!(view["job"]["status"], "cancelled");
        assert_eq!(view["job"]["parts"][0]["status"], "completed");
        assert_eq!(view["job"]["parts"][1]["status"], "pending");
        assert_eq!(view["current"]["segments"][0]["text"], "第一片完整回执");
        let count = view["versions"].as_array().unwrap().len();
        println!(
            "停止窗口 {boundary:?}，停止读库失败={read_failure}：稿数={count}，服务实收={}",
            server.requests.lock().unwrap().len()
        );
        assert_eq!(count, 1);
        assert_eq!(server.requests.lock().unwrap().len(), 1);
        assert!(!f.host.has_active());
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 3)]
async fn stop_pending_receipt_cannot_cancel_a_replacement_dataset() {
    let f = Fixture::new();
    let (release, hold) = std::sync::mpsc::channel();
    let server = Server::new(move |_, _| {
        let _ = hold.recv_timeout(Duration::from_secs(8));
        reply(json!({"text":"旧数据集迟到的回执"}))
    });
    let cfg = f.provider(Purpose::Asr, &server.endpoint);
    let job = f.import(1);
    start(&f, &job, &cfg.version, vec![&job.parts[0].id]).await;
    wait_for_state(|| !server.requests.lock().unwrap().is_empty()).await;
    let task = list::<ModelTask>(&f.runtime.lock().unwrap().conn, "tasks")
        .unwrap()
        .remove(0);
    f.runtime.lock().unwrap().conn.execute_batch(
        "CREATE TEMP TRIGGER cut_cancel BEFORE UPDATE ON tasks WHEN json_extract(NEW.data,'$.status')='cancelled' BEGIN SELECT RAISE(ABORT,'test write'); END"
    ).unwrap();
    assert_eq!(
        f.cmd(json!({"kind":"stop","jobId":job.id}))
            .await
            .unwrap_err()
            .code,
        "WRITE_FAILED"
    );
    let mut replacement = task.clone();
    replacement.dataset_id = id();
    replacement.generation = id();
    replacement.content = "新数据集中的同号任务".into();
    {
        let mut store = f.runtime.store.lock().unwrap();
        store.conn.execute_batch("DROP TRIGGER cut_cancel").unwrap();
        store.dataset_id = replacement.dataset_id.clone();
        put(&store.conn, "tasks", &replacement.id, &replacement).unwrap();
    }
    assert!(!f.host.has_active());
    assert!(!f.runtime.change_task(&task, |t| t.content.clear()).unwrap());
    release.send(()).unwrap();
    let current: ModelTask = get(&f.runtime.lock().unwrap().conn, "tasks", &task.id).unwrap();
    assert_eq!(current.generation, replacement.generation);
    assert_eq!(current.content, replacement.content);
    assert_eq!(current.status, "running");
    assert_eq!(server.requests.lock().unwrap().len(), 1);
    println!("换数据集后，同号任务的代次、状态及正文保留，旧回执拒收。");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 3)]
async fn host_fault_stop_retries_terminal_write_without_sending_the_next_part() {
    let f = Fixture::new();
    let (release, response) = std::sync::mpsc::channel();
    let server = Server::new(move |i, _| {
        if i == 1 {
            let _ = response.recv_timeout(Duration::from_secs(5));
        }
        reply(json!({"text":if i == 0 {"已存第一段"} else {"已停止的服务回包"}}))
    });
    let cfg = f.provider(Purpose::Asr, &server.endpoint);
    let job = f.import(61);
    start(
        &f,
        &job,
        &cfg.version,
        job.parts.iter().map(|p| &p.id).collect(),
    )
    .await;
    wait_for_state(|| server.requests.lock().unwrap().len() == 2).await;
    f.runtime.lock().unwrap().conn.execute_batch(
        "CREATE TEMP TRIGGER cut BEFORE UPDATE ON audio_jobs WHEN json_extract(NEW.data,'$.status')='cancelled' BEGIN SELECT RAISE(ABORT,'test IO'); END;"
    ).unwrap();
    let stop = json!({"kind":"stop","jobId":job.id});
    assert_eq!(f.cmd(stop.clone()).await.unwrap_err().code, "WRITE_FAILED");
    let second = f.cmd(stop.clone()).await;
    println!(
        "12 停止后的写入仍失败，第二次停止={:?}，宿主待处理={}",
        second.as_ref().map(|j| &j["status"]).map_err(|e| &e.code),
        f.host.has_active()
    );
    assert!(second.is_err() && f.host.has_active());
    f.runtime
        .lock()
        .unwrap()
        .conn
        .execute_batch("DROP TRIGGER cut")
        .unwrap();
    let stopped = f.cmd(stop).await.unwrap();
    assert_eq!(stopped["status"], "cancelled");
    assert_eq!(stopped["parts"][0]["body"], "已存第一段");
    assert_eq!(stopped["parts"][1]["status"], "cancelled");
    assert_eq!(stopped["parts"][2]["status"], "pending");
    release.send(()).unwrap();
    tokio::time::sleep(Duration::from_millis(210)).await;
    assert_eq!(server.requests.lock().unwrap().len(), 2);
    let current = f.cmd(json!({"kind":"view","jobId":job.id})).await.unwrap();
    assert_eq!(current["current"]["segments"][0]["text"], "已存第一段");
    assert!(!f.host.has_active());
    println!("12 恢复写入后作业及第二段均已取消，第一段逐字保留，服务端实收 2 次，第三段未发送");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 3)]
async fn host_fault_model_read_failure_still_allows_stop_before_service_response() {
    let f = Fixture::new();
    let (release, response) = std::sync::mpsc::channel();
    let server = Server::new(move |_, _| {
        let _ = response.recv_timeout(Duration::from_secs(5));
        reply(json!({"text":"迟到的文字"}))
    });
    let cfg = f.provider(Purpose::Asr, &server.endpoint);
    let job = f.import(31);
    start(
        &f,
        &job,
        &cfg.version,
        job.parts.iter().map(|p| &p.id).collect(),
    )
    .await;
    wait_for_state(|| !server.requests.lock().unwrap().is_empty()).await;
    let log = f.runtime.lock().unwrap().root.join("operations.log");
    f.runtime.lock().unwrap().conn.execute_batch("CREATE TEMP VIEW tasks AS SELECT id, abs(-9223372036854775808) AS data FROM main.tasks").unwrap();
    wait_for_state(|| {
        f.host
            .active
            .lock()
            .unwrap()
            .runs
            .get(&job.id)
            .is_some_and(|r| r.finished.is_some())
            || fs::read_to_string(&log)
                .is_ok_and(|s| s.lines().any(|line| line.ends_with("WRITE_FAILED")))
    })
    .await;
    f.runtime
        .lock()
        .unwrap()
        .conn
        .execute_batch("DROP VIEW temp.tasks")
        .unwrap();
    let stop = f.cmd(json!({"kind":"stop","jobId":job.id})).await;
    println!(
        "12 等待模型期间读任务失败，恢复读取后停止={:?}",
        stop.as_ref().map(|j| &j["status"]).map_err(|e| &e.code)
    );
    release.send(()).unwrap();
    assert_eq!(stop.unwrap()["status"], "cancelled");
    tokio::time::sleep(Duration::from_millis(230)).await;
    let saved = f.job(&job.id);
    assert_eq!(saved.status, "cancelled");
    assert_eq!(saved.parts[0].status, "cancelled");
    assert!(saved.parts.iter().all(|p| p.body.is_empty()));
    let tasks = list::<ModelTask>(&f.runtime.lock().unwrap().conn, "tasks").unwrap();
    assert_eq!(tasks.len(), 1);
    assert_eq!(tasks[0].status, "cancelled");
    assert_eq!(server.requests.lock().unwrap().len(), 1);
    println!("12 模型与作业均已取消，迟到正文未入稿，服务端实收 1 次");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 3)]
async fn host_fault_review_recovery_keeps_partial_coverage_and_one_report_per_call() {
    let f = Fixture::new();
    let asr = Server::new(|i, _| {
        if i == 0 {
            reply(json!({"text":"成功的原文"}))
        } else {
            (500, "{}".into(), Duration::ZERO)
        }
    });
    let cfg = f.provider(Purpose::Asr, &asr.endpoint);
    let job = f.import(31);
    start(
        &f,
        &job,
        &cfg.version,
        job.parts.iter().map(|p| &p.id).collect(),
    )
    .await;
    let partial = f.finished(&job.id).await;
    assert_eq!(partial.status, "partial");
    let version = partial.current_transcript_version_id.unwrap();
    let t: Transcript = get(
        &f.runtime.lock().unwrap().conn,
        "transcript_versions",
        &version,
    )
    .unwrap();
    let report=json!({"points":[{"kind":"practice","segmentId":t.segments[0].id,"quote":"成功","text":"请复练"}]}).to_string();
    let chat = Server::new(move |_, _| {
        (
            200,
            format!(
                "data: {}\n\ndata: [DONE]\n\n",
                json!({"choices":[{"delta":{"content":report}}]})
            ),
            Duration::ZERO,
        )
    });
    let cfg = f.provider(Purpose::Chat, &chat.endpoint);
    for count in [1, 2] {
        if count == 2 {
            f.runtime.lock().unwrap().conn.execute_batch("CREATE TEMP TRIGGER cut BEFORE INSERT ON audio_reviews BEGIN SELECT RAISE(ABORT,'test IO'); END;").unwrap();
        }
        f.cmd(json!({"kind":"review","jobId":job.id,"expectedRevision":f.job(&job.id).revision,"operationId":id(),"providerVersion":cfg.version,"transcriptVersionId":version})).await.unwrap();
        if count == 2 {
            wait_for_state(|| {
                f.host
                    .active
                    .lock()
                    .unwrap()
                    .runs
                    .get(&job.id)
                    .is_some_and(|r| r.finished.is_some())
            })
            .await;
            assert!(f.host.has_active());
            f.runtime
                .lock()
                .unwrap()
                .conn
                .execute_batch("DROP TRIGGER cut")
                .unwrap();
            f.cmd(json!({"kind":"view","jobId":job.id})).await.unwrap();
        }
        let after = f.finished(&job.id).await;
        println!(
            "12 复盘写入中断={}，作业={}，第二段={}",
            count == 2,
            after.status,
            after.parts[1].status
        );
        assert_eq!(after.status, "partial");
        assert_eq!(after.parts[0].body, "成功的原文");
        assert_eq!(after.parts[1].status, "failed");
        assert_eq!(chat.requests.lock().unwrap().len(), count);
        let reports = list::<Review>(&f.runtime.lock().unwrap().conn, "audio_reviews").unwrap();
        assert_eq!(reports.len(), count);
        assert!(
            reports
                .iter()
                .all(|r| r.transcript_version_id == version && r.points[0].quote == "成功")
        );
    }
}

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
    for (seconds, previous) in [
        (1, "none"),
        (31, "none"),
        (1, "http"),
        (31, "http"),
        (1, "empty"),
        (31, "empty"),
        (1, "long"),
        (31, "long"),
        (1, "nul"),
        (31, "nul"),
    ] {
        let f = Fixture::new();
        let server = Server::new(move |i, _| match (i, previous) {
            (0, "http") => (500, "{}".into(), Duration::ZERO),
            (0, "empty") => reply(json!({"text":"\t　"})),
            (0, "long") => reply(json!({"text":"字".repeat(16_667)})),
            (0, "nul") => reply(json!({"text":"前\0后"})),
            _ => reply(json!({"text":"旧版回执"})),
        });
        let previous_failure = previous != "none";
        let provider = f.provider(Purpose::Asr, &server.endpoint);
        let mut old = f.import(seconds);
        if previous_failure {
            start(&f, &old, &provider.version, vec![&old.parts[0].id]).await;
            old = f.finished(&old.id).await;
            assert_eq!(old.parts[0].status, "failed");
        }
        let prior_task = old.parts[0].task_id.clone();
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
        old.current_transcript_version_id = None;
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
            assert_eq!(repaired.parts[0].task_id, prior_task);
            assert!(repaired.parts.iter().all(|p| p.body.is_empty()));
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
        if let Some(prior) = prior_task {
            assert_eq!(
                get::<ModelTask>(&store.conn, "tasks", &prior)
                    .unwrap()
                    .status,
                if previous == "http" {
                    "failed"
                } else {
                    "completed"
                }
            );
        }
        assert_eq!(
            server.requests.lock().unwrap().len(),
            if previous_failure { 2 } else { 1 }
        );
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn old_unbound_asr_keeps_two_valid_receipts_for_user_review() {
    let f = Fixture::new();
    let texts = ["a".repeat(50_000), "第二份有效回执".into()];
    let replies = texts.clone();
    let server = Server::new(move |i, _| reply(json!({"text": replies[i]})));
    let asr = f.provider(Purpose::Asr, &server.endpoint);
    let mut old = f.import(1);
    let mut receipts = vec![];
    for text in &texts {
        start(&f, &old, &asr.version, vec![&old.parts[0].id]).await;
        let done = f.finished(&old.id).await;
        assert_eq!(done.parts[0].status, "completed");
        assert!(&done.parts[0].body == text);
        receipts.push(done.parts[0].task_id.clone().unwrap());
        // 模拟每次都保留了模型回执，但旧版尚未登记区段和稿本。
        let store = f.runtime.lock().unwrap();
        store
            .conn
            .execute("DELETE FROM transcript_versions WHERE job_id=?1", [&old.id])
            .unwrap();
        old.status = "failed".into();
        old.save(&store.conn).unwrap();
    }

    let store = f.runtime.lock().unwrap();
    for _ in 0..2 {
        recover_local(&store).unwrap();
        let job: Job = get(&store.conn, "audio_jobs", &old.id).unwrap();
        assert!(job.parts[0].task_id.is_none());
        assert!(job.parts[0].body.is_empty());
        assert!(job.error.unwrap().contains("2 份识别回执无法确定所属区段"));
    }
    assert_ne!(receipts[0], receipts[1]);
    for (id, text) in receipts.iter().zip(texts) {
        assert!(get::<ModelTask>(&store.conn, "tasks", id).unwrap().content == text);
    }
    assert_eq!(server.requests.lock().unwrap().len(), 2);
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
    let job = f.import(31);
    start(
        &f,
        &job,
        &asr.version,
        job.parts.iter().map(|p| &p.id).collect(),
    )
    .await;
    let done = f.finished(&job.id).await;
    let first = done.current_transcript_version_id.as_ref().unwrap();
    f.cmd(json!({"kind":"correct","jobId":job.id,"expectedRevision":done.revision,"parentId":first,
        "operationId":id(),"segments":[{"id":id(),"source":"user_recollection","speaker":"本人","text":"第二版"}]})).await.unwrap();
    let store = f.runtime.lock().unwrap();
    let archive = crate::backup::export(&store, false, false).unwrap();
    let fresh = tempfile::tempdir().unwrap();
    let mut target = Store::open(fresh.path()).unwrap();
    let staged = crate::backup::prepare_path(&target, Path::new(&archive.path)).unwrap();
    let token = staged.preview.token.clone();
    crate::backup::commit(&mut target, staged, &token, true, false).unwrap();
    let mut historical: Transcript = get(&store.conn, "transcript_versions", first).unwrap();
    let restored: Transcript = get(&target.conn, "transcript_versions", first).unwrap();
    assert_eq!(restored.parts, historical.parts);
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
        (original_part.task_id.clone(), "不匹配的正文"),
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
    historical.parts[0] = original_part;
    let second_task = historical.parts[1].task_id.clone();
    historical.parts[1].task_id = historical.parts[0].task_id.clone();
    // 第一种在同一版内重复；第二种仅与其他版本的真实归属冲突。
    for first_task in [historical.parts[0].task_id.clone(), second_task] {
        historical.parts[0].task_id = first_task;
        store
            .conn
            .execute(
                "UPDATE transcript_versions SET data=?1 WHERE id=?2",
                params![encode(&historical).unwrap(), first],
            )
            .unwrap();
        assert!(
            crate::backup::export(&store, false, false)
                .unwrap_err()
                .message
                .contains("不同的音频区段")
        );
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
