use crate::{
    domain::{AppError, Result, id, now, text, timestamp},
    interview::{InterviewReport, InterviewSession},
    s4::{BusinessLink, PracticeOrigin},
    source::{check_dataset, prior_operation},
    store::{Store, bump, digest, encode, get, list, revision},
};
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use serde_json::{Value, json};
use std::{collections::HashSet, sync::OnceLock};

#[cfg(test)]
mod tests;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct QuestionText {
    question_id: String,
    group: String,
    tag: String,
    prompt: String,
    answer: String,
    follow_up: String,
    follow_up_answer: String,
    pitfall: String,
    scope: String,
    source_title: String,
    source_url: String,
    reviewed_on: String,
}

#[derive(Clone, Serialize, Deserialize)]
struct Question {
    id: String,
    #[serde(flatten)]
    content: QuestionText,
}

impl QuestionText {
    fn version_id(&self) -> Result<String> {
        Ok(format!(
            "qv-{}-{}",
            self.question_id,
            digest(encode(self)?.as_bytes())
        ))
    }
}

const GROUPS: [(&str, &str, &str); 6] = [
    ("408", "cs", include_str!("../knowledge/408.tsv")),
    ("前端与全栈", "web", include_str!("../knowledge/front.tsv")),
    ("后端", "be", include_str!("../knowledge/back.tsv")),
    ("AI Agent", "agent", include_str!("../knowledge/agent.tsv")),
    ("算法与大模型", "ml", include_str!("../knowledge/algo.tsv")),
    (
        "项目工程",
        "eng",
        include_str!("../knowledge/engineering.tsv"),
    ),
];

fn catalog() -> Result<&'static Vec<Question>> {
    static CATALOG: OnceLock<Result<Vec<Question>>> = OnceLock::new();
    CATALOG
        .get_or_init(|| {
            let mut questions = Vec::with_capacity(120);
            for (group, prefix, data) in GROUPS {
                let rows = data.lines().skip(1).collect::<Vec<_>>();
                if rows.len() != 20 {
                    return Err(AppError::invalid("内置题组条数不正确。"));
                }
                for (index, row) in rows.iter().enumerate() {
                    let fields = row.split('\t').collect::<Vec<_>>();
                    let [
                        question_id,
                        tag,
                        prompt,
                        answer,
                        follow_up,
                        follow_up_answer,
                        pitfall,
                        scope,
                        source_title,
                        source_url,
                        reviewed_on,
                    ] = fields.as_slice()
                    else {
                        return Err(AppError::invalid("内置题目字段不完整。"));
                    };
                    if fields.iter().any(|s| s.trim().is_empty())
                        || **question_id != format!("{prefix}-{:02}", index + 1)
                        || reqwest::Url::parse(source_url).map_or(true, |url| {
                            url.scheme() != "https" || url.host_str().is_none()
                        })
                        || chrono::NaiveDate::parse_from_str(reviewed_on, "%Y-%m-%d").is_err()
                    {
                        return Err(AppError::invalid("内置题目缺少内容或标识不正确。"));
                    }
                    let content = QuestionText {
                        question_id: (*question_id).into(),
                        group: group.into(),
                        tag: (*tag).into(),
                        prompt: (*prompt).into(),
                        answer: (*answer).into(),
                        follow_up: (*follow_up).into(),
                        follow_up_answer: (*follow_up_answer).into(),
                        pitfall: (*pitfall).into(),
                        scope: (*scope).into(),
                        source_title: (*source_title).into(),
                        source_url: (*source_url).into(),
                        reviewed_on: (*reviewed_on).into(),
                    };
                    questions.push(Question {
                        id: content.version_id()?,
                        content,
                    });
                }
            }
            Ok(questions)
        })
        .as_ref()
        .map_err(Clone::clone)
}

pub fn seed(conn: &Connection) -> Result<()> {
    // May run inside the backup restore transaction as well as at local startup.
    conn.execute_batch("SAVEPOINT seed_knowledge")?;
    let result = (|| -> Result<()> {
        let mut insert = conn.prepare_cached("INSERT INTO question_versions(id,question_id,data) VALUES (?1,?2,?3) ON CONFLICT(id) DO NOTHING")?;
        for q in catalog()? {
            insert.execute(params![q.id, q.content.question_id, encode(q)?])?;
        }
        Ok(())
    })();
    if result.is_err() {
        conn.execute_batch("ROLLBACK TO seed_knowledge")?;
    }
    conn.execute_batch("RELEASE seed_knowledge")?;
    result
}

pub fn question_text(conn: &Connection, version_id: &str) -> Result<String> {
    Ok(get::<Question>(conn, "question_versions", version_id)?
        .content
        .prompt)
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Note {
    id: String,
    note_id: String,
    question_version_id: String,
    previous_version_id: Option<String>,
    body: String,
    saved_at: String,
    origin: PracticeOrigin,
    link: BusinessLink,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
enum Activity {
    Studied,
    Practice,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct LearningRecord {
    id: String,
    question_version_id: String,
    activity: Activity,
    saved_at: String,
    origin: PracticeOrigin,
    link: BusinessLink,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(
    tag = "action",
    rename_all = "snake_case",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub enum KnowledgeCommand {
    List,
    Source {
        origin: PracticeOrigin,
    },
    Detail {
        question_version_id: String,
    },
    SaveNote {
        operation_id: String,
        expected_revision: u64,
        question_version_id: String,
        previous_version_id: Option<String>,
        body: String,
        origin: PracticeOrigin,
        link: BusinessLink,
    },
    MarkStudied {
        operation_id: String,
        expected_revision: u64,
        question_version_id: String,
        origin: PracticeOrigin,
        link: BusinessLink,
    },
}

fn related<T: DeserializeOwned>(conn: &Connection, sql: &str, question_id: &str) -> Result<Vec<T>> {
    let mut stmt = conn.prepare_cached(sql)?;
    let raw = stmt.query_map([question_id], |r| r.get::<_, String>(0))?;
    raw.map(|row| Ok(serde_json::from_str(&row?)?)).collect()
}

const NOTES: &str = "SELECT n.data FROM note_versions n JOIN question_versions q ON q.id=n.question_version_id WHERE q.question_id=?1 ORDER BY n.rowid DESC";
const RECORDS: &str = "SELECT l.data FROM learning_records l JOIN question_versions q ON q.id=l.question_version_id WHERE q.question_id=?1 ORDER BY l.rowid DESC";

fn detail(conn: &Connection, version: &str) -> Result<Value> {
    let question: Question = get(conn, "question_versions", version)?;
    let logical_id = &question.content.question_id;
    let versions = related::<Question>(
        conn,
        "SELECT data FROM question_versions WHERE question_id=?1 ORDER BY rowid DESC",
        logical_id,
    )?;
    let notes = related::<Note>(conn, NOTES, logical_id)?;
    let records = related::<LearningRecord>(conn, RECORDS, logical_id)?;
    Ok(
        json!({"question":question,"versions":versions,"notes":notes,"records":records,"revision":revision(conn)?}),
    )
}

fn validate_context(
    conn: &Connection,
    version: &str,
    origin: &PracticeOrigin,
    link: &BusinessLink,
) -> Result<()> {
    if origin.question_version_id.as_deref() != Some(version) {
        return Err(AppError::invalid("学习记录与来源题版不一致。"));
    }
    origin.validate(conn)?;
    link.validate(conn)?;
    if let Some(report_id) = &origin.report_id {
        let report: InterviewReport = get(conn, "interview_reports", report_id)?;
        let session: InterviewSession = get(conn, "interview_sessions", &report.session_id)?;
        if link.application_id.is_some() && session.application_id != link.application_id {
            return Err(AppError::invalid("所选申请与原报告不一致。"));
        }
        if let Some(other_id) = link.session_id.as_ref().filter(|id| **id != session.id) {
            let other: InterviewSession = get(conn, "interview_sessions", other_id)?;
            if other.application_id != session.application_id
                || !other.practice_origin.as_ref().is_some_and(|o| {
                    o.report_id == origin.report_id
                        && o.weakness_index == origin.weakness_index
                        && o.correction_id == origin.correction_id
                })
            {
                return Err(AppError::invalid(
                    "请选择原报告的场次或由同一薄弱点创建的复练场次。",
                ));
            }
        }
    }
    Ok(())
}

fn save_record(conn: &Connection, record: &LearningRecord) -> Result<()> {
    validate_context(
        conn,
        &record.question_version_id,
        &record.origin,
        &record.link,
    )?;
    conn.execute(
        "INSERT INTO learning_records(id,question_version_id,data) VALUES (?1,?2,?3)",
        params![record.id, record.question_version_id, encode(record)?],
    )?;
    Ok(())
}

pub fn record_practice(conn: &Connection, session_id: &str, origin: &PracticeOrigin) -> Result<()> {
    let version = origin
        .question_version_id
        .as_ref()
        .ok_or_else(|| AppError::invalid("复练缺少题版。"))?;
    let session: InterviewSession = get(conn, "interview_sessions", session_id)?;
    if session.practice_origin.as_ref() != Some(origin) {
        return Err(AppError::invalid("复练场次保存的来源与学习记录不一致。"));
    }
    let record = LearningRecord {
        id: session_id.to_owned(),
        question_version_id: version.clone(),
        activity: Activity::Practice,
        saved_at: session.created_at,
        origin: origin.clone(),
        link: BusinessLink {
            session_id: Some(session_id.into()),
            application_id: session.application_id,
            interview_id: None,
        },
    };
    let prior: Option<String> = conn
        .query_row(
            "SELECT data FROM learning_records WHERE id=?1",
            [session_id],
            |row| row.get(0),
        )
        .optional()?;
    if let Some(data) = prior {
        if encode(&record)? == data {
            return Ok(());
        }
        return Err(AppError::invalid("此复练场次已有不同的学习记录。"));
    }
    save_record(conn, &record)
}

pub fn handle(store: &mut Store, dataset_id: &str, command: KnowledgeCommand) -> Result<Value> {
    check_dataset(store, dataset_id)?;
    let (operation, expected) = match &command {
        KnowledgeCommand::List => {
            let studied = store.conn.prepare_cached("SELECT DISTINCT q.question_id FROM learning_records l JOIN question_versions q ON q.id=l.question_version_id")?
                .query_map([],|r|r.get::<_,String>(0))?.collect::<rusqlite::Result<HashSet<_>>>()?;
            let noted = store
                .conn
                .prepare_cached("SELECT DISTINCT note_id FROM note_versions")?
                .query_map([], |r| r.get::<_, String>(0))?
                .collect::<rusqlite::Result<HashSet<_>>>()?;
            let mut stmt = store.conn.prepare("SELECT id,application_id,json_extract(data,'$.role'),json_extract(data,'$.createdAt') FROM interview_sessions ORDER BY rowid DESC")?;
            let sessions = stmt.query_map([], |r| Ok(json!({"id":r.get::<_,String>(0)?,"applicationId":r.get::<_,Option<String>>(1)?,
                "role":r.get::<_,String>(2)?,"createdAt":r.get::<_,String>(3)?})))?.collect::<rusqlite::Result<Vec<_>>>()?;
            return Ok(json!({"questions": catalog()?.iter().map(|q| json!({
            "id":q.id,"questionId":q.content.question_id,"group":q.content.group,"tag":q.content.tag,"prompt":q.content.prompt,
            "hasNotes":noted.contains(&q.content.question_id),"hasLearning":studied.contains(&q.content.question_id)
            })).collect::<Vec<_>>(), "sessions":sessions, "revision":revision(&store.conn)?}));
        }
        KnowledgeCommand::Source { origin } => {
            origin.validate(&store.conn)?;
            if let Some(id) = &origin.report_id {
                let report: InterviewReport = get(&store.conn, "interview_reports", id)?;
                let session: InterviewSession =
                    get(&store.conn, "interview_sessions", &report.session_id)?;
                return Ok(
                    json!({"reportId":id,"sessionId":session.id,"applicationId":session.application_id,
                    "weakness":origin.weakness_index.map(|i|&report.content.weaknesses[i]),
                    "bindings":report_bindings(&store.conn, &origin)?}),
                );
            }
            return Ok(Value::Null);
        }
        KnowledgeCommand::Detail {
            question_version_id,
        } => return detail(&store.conn, question_version_id),
        KnowledgeCommand::SaveNote {
            operation_id,
            expected_revision,
            ..
        }
        | KnowledgeCommand::MarkStudied {
            operation_id,
            expected_revision,
            ..
        } => (operation_id.clone(), *expected_revision),
    };
    text(&operation, "操作标识", true, 128)?;
    let hash = digest(encode(&("knowledge", dataset_id, &command))?.as_bytes());
    let tx = store.conn.transaction()?;
    if let Some(result) = prior_operation(&tx, &operation, &hash)? {
        return Ok(result);
    }
    if revision(&tx)? != expected {
        return Err(AppError::new(
            "REVISION_CONFLICT",
            "本地数据已更新，请刷新后核对并重试。",
        ));
    }
    let version = match command {
        KnowledgeCommand::SaveNote {
            question_version_id,
            previous_version_id,
            body,
            origin,
            link,
            ..
        } => {
            text(&body, "个人笔记", true, 32_000)?;
            validate_context(&tx, &question_version_id, &origin, &link)?;
            let question: Question = get(&tx, "question_versions", &question_version_id)?;
            let note_id = question.content.question_id;
            let latest: Option<String> = tx
                .query_row(
                    "SELECT id FROM note_versions WHERE note_id=?1 ORDER BY rowid DESC LIMIT 1",
                    [&note_id],
                    |r| r.get(0),
                )
                .optional()?;
            if latest != previous_version_id {
                return Err(AppError::new(
                    "REVISION_CONFLICT",
                    "这道题的笔记已有新版本，请先核对原文。",
                ));
            }
            let note = Note {
                id: id(),
                note_id,
                question_version_id: question_version_id.clone(),
                previous_version_id,
                body,
                saved_at: now(),
                origin,
                link,
            };
            tx.execute("INSERT INTO note_versions(id,note_id,question_version_id,data) VALUES (?1,?2,?3,?4)",
                params![note.id, note.note_id, note.question_version_id, encode(&note)?])?;
            question_version_id
        }
        KnowledgeCommand::MarkStudied {
            question_version_id,
            origin,
            link,
            ..
        } => {
            save_record(
                &tx,
                &LearningRecord {
                    id: id(),
                    question_version_id: question_version_id.clone(),
                    activity: Activity::Studied,
                    saved_at: now(),
                    origin,
                    link,
                },
            )?;
            question_version_id
        }
        _ => unreachable!(),
    };
    bump(&tx)?;
    let result = json!({"questionVersionId":version,"revision":revision(&tx)?});
    tx.execute(
        "INSERT INTO operations(id,request_hash,result) VALUES (?1,?2,?3)",
        params![operation, hash, encode(&result)?],
    )?;
    tx.commit()?;
    Ok(result)
}

fn report_bindings(conn: &Connection, origin: &PracticeOrigin) -> Result<Vec<Value>> {
    let mut stmt = conn.prepare_cached(
        "WITH materials(id, version, data, note, kind) AS (
            SELECT id, question_version_id, data, id, 'note' FROM note_versions
            UNION ALL
            SELECT id, question_version_id, data, json_extract(data,'$.origin.noteVersionId'),
                   json_extract(data,'$.activity') FROM learning_records
         )
         SELECT m.id, m.kind, m.version, m.note, json_extract(m.data,'$.origin'),
                json_extract(q.data,'$.prompt'), json_extract(m.data,'$.link.sessionId')
         FROM materials m JOIN question_versions q ON q.id=m.version
         WHERE json_extract(m.data,'$.origin.reportId')=?1
           AND (?2 IS NULL OR json_extract(m.data,'$.origin.weaknessIndex')=?2)
           AND (?3 IS NULL OR json_extract(m.data,'$.origin.correctionId')=?3)
         ORDER BY json_extract(m.data,'$.savedAt') DESC, m.id",
    )?;
    let mut rows = stmt.query(params![
        origin.report_id,
        origin.weakness_index.map(|i| i as i64),
        origin.correction_id
    ])?;
    let mut bindings = Vec::new();
    while let Some(row) = rows.next()? {
        let mut pinned: PracticeOrigin = serde_json::from_str(&row.get::<_, String>(4)?)?;
        pinned.question_version_id = Some(row.get(2)?);
        pinned.note_version_id = row.get(3)?;
        bindings.push(json!({"id":row.get::<_,String>(0)?, "kind":row.get::<_,String>(1)?,
            "origin":pinned, "prompt":row.get::<_,String>(5)?, "sessionId":row.get::<_, Option<String>>(6)?}));
    }
    Ok(bindings)
}

pub fn validate_database(conn: &Connection) -> Result<()> {
    for (table, key) in [
        (
            "question_versions",
            "question_id IS NOT json_extract(data,'$.questionId')",
        ),
        (
            "note_versions",
            "note_id IS NOT json_extract(data,'$.noteId') OR question_version_id IS NOT json_extract(data,'$.questionVersionId')",
        ),
        (
            "learning_records",
            "question_version_id IS NOT json_extract(data,'$.questionVersionId')",
        ),
    ] {
        if conn
            .prepare(&format!(
                "SELECT 1 FROM {table} WHERE id IS NOT json_extract(data,'$.id') OR {key} LIMIT 1"
            ))?
            .exists([])?
        {
            return Err(AppError::invalid("学习资料的数据标识与行不一致。"));
        }
    }
    for q in list::<Question>(conn, "question_versions")? {
        if q.id != q.content.version_id()? || !q.content.source_url.starts_with("https://") {
            return Err(AppError::invalid("题版内容、来源或标识不匹配。"));
        }
    }
    let mut latest = std::collections::HashMap::new();
    let mut earlier_notes = HashSet::new();
    for note in list::<Note>(conn, "note_versions")? {
        timestamp(&note.saved_at)?;
        text(&note.body, "个人笔记", true, 32_000)?;
        validate_context(conn, &note.question_version_id, &note.origin, &note.link)?;
        let question: Question = get(conn, "question_versions", &note.question_version_id)?;
        if question.content.question_id != note.note_id
            || note
                .origin
                .note_version_id
                .as_ref()
                .is_some_and(|id| !earlier_notes.contains(id))
            || latest.insert(note.note_id.clone(), note.id.clone()) != note.previous_version_id
        {
            return Err(AppError::invalid("笔记历史或题版关联不完整。"));
        }
        earlier_notes.insert(note.id);
    }
    let mut practice_sessions = HashSet::new();
    for record in list::<LearningRecord>(conn, "learning_records")? {
        timestamp(&record.saved_at)?;
        validate_context(
            conn,
            &record.question_version_id,
            &record.origin,
            &record.link,
        )?;
        if let Activity::Practice = record.activity {
            let sid = record
                .link
                .session_id
                .as_deref()
                .ok_or_else(|| AppError::invalid("复练记录缺少场次。"))?;
            let session: InterviewSession = get(conn, "interview_sessions", sid)?;
            if session.practice_origin.as_ref() != Some(&record.origin)
                || !practice_sessions.insert(sid.to_string())
            {
                return Err(AppError::invalid("复练场次与学习来源不匹配。"));
            }
        }
    }
    let mut fixed = conn.prepare("SELECT id FROM interview_sessions WHERE json_type(data,'$.practiceOrigin.questionVersionId')='text'")?;
    for sid in fixed.query_map([], |row| row.get::<_, String>(0))? {
        if !practice_sessions.contains(&sid?) {
            return Err(AppError::invalid("固定题复练场次缺少学习记录。"));
        }
    }
    Ok(())
}
