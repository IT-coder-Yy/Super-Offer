use super::*;

fn command(store: &mut Store, input: Value) -> Result<Value> {
    let dataset = store.dataset_id.clone();
    handle(store, &dataset, serde_json::from_value(input)?)
}

fn note(store: &Store, version: &str, previous: Option<&str>, body: &str) -> Value {
    json!({"action":"save_note","questionVersionId":version,"operationId":id(),"expectedRevision":revision(&store.conn).unwrap(),
        "previousVersionId":previous,"body":body,"origin":{"questionVersionId":version},"link":{}})
}
fn studied(store: &Store, version: &str) -> Value {
    json!({"action":"mark_studied","questionVersionId":version,"operationId":id(),"expectedRevision":revision(&store.conn).unwrap(),
        "origin":{"questionVersionId":version},"link":{}})
}
fn summary(conn: &Connection, version: &str) -> Value {
    detail(conn, version).unwrap()
}

#[test]
fn all_six_groups_have_twenty_distinct_reviewed_questions() {
    let questions = catalog().unwrap();
    assert_eq!(questions.len(), 120);
    assert_eq!(
        questions
            .iter()
            .map(|q| &q.content.question_id)
            .collect::<HashSet<_>>()
            .len(),
        120
    );
    assert_eq!(
        questions
            .iter()
            .map(|q| &q.content.prompt)
            .collect::<HashSet<_>>()
            .len(),
        120
    );
    for (name, _, _) in GROUPS {
        assert_eq!(
            questions.iter().filter(|q| q.content.group == name).count(),
            20
        );
    }
    for q in questions {
        assert!(q.content.source_url.starts_with("https://"));
        assert!(chrono::NaiveDate::parse_from_str(&q.content.reviewed_on, "%Y-%m-%d").is_ok());
    }
    let license = include_str!("../../knowledge/LICENSE.md");
    assert!(
        license.contains("Super-Offer 贡献者")
            && license.contains("https://creativecommons.org/licenses/by/4.0/")
    );
}

#[test]
fn notes_survive_reseed_update_and_restart_with_original_text_and_learning_record() {
    let dir = tempfile::tempdir().unwrap();
    let mut store = Store::open(dir.path()).unwrap();
    let current = catalog().unwrap()[0].clone();
    // Simulate a user's installed older package, before they run today's seed.
    store
        .conn
        .execute("DELETE FROM question_versions WHERE id=?1", [&current.id])
        .unwrap();
    let mut older = current.clone();
    older.content.prompt = "合成旧题：请用自己的话说明消息边界。".into();
    older.id = older.content.version_id().unwrap();
    store
        .conn
        .execute(
            "INSERT INTO question_versions VALUES (?1,?2,?3)",
            params![older.id, older.content.question_id, encode(&older).unwrap()],
        )
        .unwrap();
    let input = note(&store, &older.id, None, "旧稿，带换行\n保留。");
    let saved = command(&mut store, input.clone()).unwrap();
    assert_eq!(command(&mut store, input.clone()).unwrap(), saved);
    let mut different = input.clone();
    different["body"] = json!("意外替换");
    assert_eq!(
        command(&mut store, different).unwrap_err().code,
        "OPERATION_CONFLICT"
    );
    let read = studied(&store, &older.id);
    command(&mut store, read.clone()).unwrap();
    command(&mut store, read).unwrap();
    drop(store);
    let mut reopened = Store::open(dir.path()).unwrap();
    let after = summary(&reopened.conn, &current.id);
    assert_eq!(after["versions"].as_array().unwrap().len(), 2);
    assert_eq!(after["notes"].as_array().unwrap().len(), 1);
    assert_eq!(after["records"].as_array().unwrap().len(), 1);
    assert_eq!(after["records"][0]["questionVersionId"], older.id);
    assert_eq!(after["notes"][0]["questionVersionId"], older.id);
    assert_eq!(
        question_text(&reopened.conn, &older.id).unwrap(),
        older.content.prompt
    );
    let old_id = after["notes"][0]["id"].as_str().unwrap();
    let next = note(&reopened, &current.id, Some(old_id), "修订内容");
    command(&mut reopened, next).unwrap();
    let old = summary(&reopened.conn, &older.id);
    let index = command(&mut reopened, json!({"action":"list"})).unwrap();
    assert_eq!(index["questions"][0]["hasNotes"], true);
    assert_eq!(index["questions"][0]["hasLearning"], true);
    assert_eq!(old["question"]["prompt"], older.content.prompt);
    assert_eq!(old["notes"][1]["id"], old_id);
    assert_eq!(old["notes"][1]["body"], "旧稿，带换行\n保留。");
    let same = PracticeOrigin {
        question_version_id: Some(current.id),
        note_version_id: Some(old_id.into()),
        ..Default::default()
    };
    same.validate(&reopened.conn).unwrap();
    let other = PracticeOrigin {
        question_version_id: Some(catalog().unwrap()[1].id.clone()),
        ..same
    };
    assert!(other.validate(&reopened.conn).is_err());
    validate_database(&reopened.conn).unwrap();
}

#[test]
fn stale_note_parent_or_foreign_dataset_cannot_overwrite_a_saved_note() {
    let dir = tempfile::tempdir().unwrap();
    let mut store = Store::open(dir.path()).unwrap();
    let version = &catalog().unwrap()[0].id;
    let first = note(&store, version, None, "甲");
    let old_revision = first["expectedRevision"].clone();
    assert!(
        handle(
            &mut store,
            "another-dataset",
            serde_json::from_value(first.clone()).unwrap()
        )
        .is_err()
    );
    command(&mut store, first).unwrap();
    let stale_parent = note(&store, version, None, "乙");
    assert_eq!(
        command(&mut store, stale_parent).unwrap_err().code,
        "REVISION_CONFLICT"
    );
    let mut stale_workspace = studied(&store, version);
    stale_workspace["expectedRevision"] = old_revision;
    assert_eq!(
        command(&mut store, stale_workspace).unwrap_err().code,
        "REVISION_CONFLICT"
    );
    assert_eq!(summary(&store.conn, version)["notes"][0]["body"], "甲");
    store
        .conn
        .execute(
            "UPDATE note_versions SET data=json_set(data,'$.id','冒用')",
            [],
        )
        .unwrap();
    assert!(validate_database(&store.conn).is_err());
}

fn put_session(conn: &Connection, id: &str, reports: &[&str], origin: Option<&PracticeOrigin>) {
    let data = json!({"id":id,"revision":1,"createdAt":now(),"updatedAt":now(),"applicationId":null,"profileVersionId":null,
        "jobSnapshotId":null,"sources":[],"contribution":"","role":"合成岗位","stage":"intern","focus":"","mode":"practice",
        "questionCount":1,"provider":null,"status":"completed","draft":"","turns":[],"pending":null,"reportIds":reports,
        "finished":true,"partial":"","error":null,"repracticeOf":origin.and_then(|s|s.report_id.clone()),"practiceOrigin":origin});
    conn.execute(
        "INSERT INTO interview_sessions(id,application_id,data) VALUES (?1,NULL,?2)",
        params![id, encode(&data).unwrap()],
    )
    .unwrap();
}

#[test]
fn a_specific_weakness_links_the_question_and_practice_to_the_original_report() {
    let dir = tempfile::tempdir().unwrap();
    let mut store = Store::open(dir.path()).unwrap();
    let q = &catalog().unwrap()[0].id;
    put_session(&store.conn, "original", &["report"], None);
    let report = json!({"id":"report","sessionId":"original","createdAt":now(),"mainNumber":null,"taskId":"synthetic",
        "content":{"summary":"摘要","referenceAnswer":"","points":[],"weaknesses":[
            {"title":"读写边界","practicePrompt":"给出拆帧例子","evidenceIds":[]},
            {"title":"应用缓冲区","practicePrompt":"描述残留处理","evidenceIds":[]}
        ]},"evidenceIds":[]});
    store
        .conn
        .execute(
            "INSERT INTO interview_reports VALUES ('report','original',?1)",
            [encode(&report).unwrap()],
        )
        .unwrap();
    let source = PracticeOrigin {
        question_version_id: Some(q.clone()),
        report_id: Some("report".into()),
        weakness_index: Some(1),
        ..Default::default()
    };
    let context = command(&mut store, json!({"action":"source","origin":source})).unwrap();
    assert_eq!(context["weakness"]["title"], "应用缓冲区");
    let old_revision = revision(&store.conn).unwrap();
    let mut input = note(&store, q, None, "复练缓冲区的条件");
    input["origin"] = json!(source);
    input["link"] = json!({"sessionId":"original"});
    command(&mut store, input).unwrap();
    let saved = summary(&store.conn, q)["notes"][0].clone();
    assert_eq!(saved["origin"]["weaknessIndex"], 1);
    assert_eq!(saved["origin"]["reportId"], "report");
    let source = PracticeOrigin {
        note_version_id: Some(saved["id"].as_str().unwrap().into()),
        ..source
    };
    put_session(&store.conn, "practice", &[], Some(&source));
    record_practice(&store.conn, "practice", &source).unwrap();
    record_practice(&store.conn, "practice", &source).unwrap();
    let record = &summary(&store.conn, q)["records"][0];
    assert_eq!(record["link"]["sessionId"], "practice");
    assert_eq!(record["origin"]["noteVersionId"], saved["id"]);
    let links = command(&mut store, json!({"action":"source","origin":source})).unwrap();
    assert_eq!(links["bindings"].as_array().unwrap().len(), 2);
    assert!(
        links["bindings"]
            .as_array()
            .unwrap()
            .iter()
            .any(|v| v["kind"] == "note" && v["origin"]["noteVersionId"] == saved["id"])
    );
    let irrelevant = command(
        &mut store,
        json!({"action":"source","origin":{"reportId":"report","weaknessIndex":0}}),
    )
    .unwrap();
    assert_eq!(irrelevant["bindings"], json!([]));
    assert_eq!(revision(&store.conn).unwrap(), old_revision + 1);
    assert_eq!(
        store
            .conn
            .query_row("SELECT count(*) FROM applications", [], |r| r
                .get::<_, i64>(0))
            .unwrap(),
        0
    );
    put_session(&store.conn, "unrelated", &[], None);
    let cross = BusinessLink {
        session_id: Some("unrelated".into()),
        ..Default::default()
    };
    assert!(validate_context(&store.conn, q, &source, &cross).is_err());
    let other_weakness = PracticeOrigin {
        weakness_index: Some(0),
        ..source.clone()
    };
    let practice_link = BusinessLink {
        session_id: Some("practice".into()),
        ..Default::default()
    };
    assert!(validate_context(&store.conn, q, &other_weakness, &practice_link).is_err());
    let out_of_bounds = PracticeOrigin {
        weakness_index: Some(2),
        ..source
    };
    assert!(out_of_bounds.validate(&store.conn).is_err());
    validate_database(&store.conn).unwrap();
    store
        .conn
        .execute("DELETE FROM learning_records WHERE id='practice'", [])
        .unwrap();
    assert!(validate_database(&store.conn).is_err());
}
