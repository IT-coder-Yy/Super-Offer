use crate::{
    domain::{AppError, Application, InterviewRound, Result},
    interview::{InterviewReport, InterviewSession},
    store::get,
};
use rusqlite::Connection;
use serde::{Deserialize, Serialize};

#[derive(Debug, Default, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct BusinessLink {
    pub application_id: Option<String>,
    pub interview_id: Option<String>,
    pub session_id: Option<String>,
}

impl BusinessLink {
    pub fn validate(&self, conn: &Connection) -> Result<()> {
        if let Some(id) = &self.application_id {
            let _: Application = get(conn, "applications", id)?;
        }
        if let Some(id) = &self.interview_id {
            let round: InterviewRound = get(conn, "interviews", id)?;
            if self.application_id.as_ref() != Some(&round.application_id) {
                return Err(AppError::invalid("面试轮次与所选申请不一致。"));
            }
        }
        if let Some(id) = &self.session_id {
            let session: InterviewSession = get(conn, "interview_sessions", id)?;
            if self.application_id.is_some() && self.application_id != session.application_id {
                return Err(AppError::invalid("练习场次与所选申请不一致。"));
            }
        }
        Ok(())
    }
}

#[derive(Debug, Default, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PracticeOrigin {
    pub question_version_id: Option<String>,
    pub report_id: Option<String>,
    pub weakness_index: Option<usize>,
    pub correction_id: Option<String>,
    pub note_version_id: Option<String>,
}

impl PracticeOrigin {
    pub fn validate(&self, conn: &Connection) -> Result<()> {
        if let Some(question) = &self.question_version_id {
            validate_reference(conn, "question_version", question)?;
        }
        if let Some(note) = &self.note_version_id {
            let same_question = conn.prepare(
                "SELECT 1 FROM note_versions n JOIN question_versions old ON old.id=n.question_version_id
                 JOIN question_versions chosen ON chosen.question_id=old.question_id WHERE n.id=?1 AND chosen.id=?2",
            )?.exists(rusqlite::params![note, self.question_version_id])?;
            if !same_question {
                return Err(AppError::invalid("笔记版本不属于所选题目。"));
            }
        }
        if let Some(id) = &self.report_id {
            let report: InterviewReport = get(conn, "interview_reports", id)?;
            let session: InterviewSession = get(conn, "interview_sessions", &report.session_id)?;
            if !session.report_ids.contains(id)
                || self
                    .weakness_index
                    .is_some_and(|i| i >= report.content.weaknesses.len())
                || self.correction_id.as_ref().is_some_and(|correction_id| {
                    !session.report_corrections.iter().any(|c| {
                        &c.id == correction_id
                            && &c.report_id == id
                            && self.weakness_index.is_none_or(|i| {
                                report.content.weaknesses[i].point_index == Some(c.point_index)
                            })
                    })
                })
            {
                return Err(AppError::invalid("薄弱点或更正记录与原报告不一致。"));
            }
        } else if self.weakness_index.is_some()
            || self.correction_id.is_some()
            || self.question_version_id.is_none()
        {
            return Err(AppError::invalid("复练缺少有效的来源题目或报告。"));
        }
        Ok(())
    }
}

pub fn validate_reference(conn: &Connection, kind: &str, id: &str) -> Result<bool> {
    let table = match kind {
        "question_version" => "question_versions",
        "note_version" => "note_versions",
        "audio_job" => "audio_jobs",
        "transcript_version" => "transcript_versions",
        "audio_review" => "audio_reviews",
        "interview_report" => "interview_reports",
        _ => return Ok(false),
    };
    if !conn
        .prepare_cached(&format!("SELECT 1 FROM {table} WHERE id=?1"))?
        .exists([id])?
    {
        return Err(AppError::invalid("引用的历史版本不存在。"));
    }
    Ok(true)
}
