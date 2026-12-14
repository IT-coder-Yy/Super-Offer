use super::{event, read_application, save_application};
use crate::domain::*;
use rusqlite::{Connection, OptionalExtension, params};
use serde_json::{Value, json};

// 原先每份申请只有一项下一步。沿用原标识和日期，空白判断与保存时一致。
pub(super) fn migrate_legacy(tx: &Connection) -> Result<()> {
    for mut app in super::list::<Application>(tx, "applications")? {
        if app.next_action.trim().is_empty() {
            if app.due_at.is_none() {
                continue;
            }
            app.next_action = "跟进申请".into();
            save_application(tx, &app)?;
        }
        write(tx, &Reminder {
            id: app.id.clone(),
            application_id: app.id,
            title: app.next_action,
            due_at: app.due_at,
            completed: false,
        })?;
    }
    Ok(())
}

pub(crate) fn list(conn: &Connection) -> Result<Vec<Reminder>> {
    let mut stmt = conn.prepare(
        "SELECT id, application_id, title, due_at, completed FROM reminders ORDER BY rowid",
    )?;
    let rows = stmt.query_map([], |r| {
        Ok(Reminder {
            id: r.get(0)?,
            application_id: r.get(1)?,
            title: r.get(2)?,
            due_at: r.get(3)?,
            completed: r.get(4)?,
        })
    })?;
    Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
}

fn first(conn: &Connection, owner: &str) -> Result<Option<(String, Option<String>)>> {
    Ok(conn.query_row(
        "SELECT title, due_at FROM reminders WHERE application_id=?1 AND completed=0
         ORDER BY due_at IS NULL, CASE length(due_at)
           WHEN 10 THEN julianday(due_at) ELSE julianday(due_at,'localtime') END,
           length(due_at) <> 10, rowid LIMIT 1",
        [owner],
        |r| Ok((r.get(0)?, r.get(1)?)),
    ).optional()?)
}

// 旧接口仍会随申请一起保存下一步。仅在用户改动它时更新首项，避免覆盖其它日程。
pub(super) fn update_next(
    tx: &Connection,
    app: &mut Application,
    title: String,
    due_at: Option<String>,
) -> Result<()> {
    if title == app.next_action && due_at == app.due_at {
        return Ok(());
    }
    // 工作区换到其他时区后，仍编辑表单里看到的那一项。
    let current = current_id(tx, app)?;
    if title.trim().is_empty() && due_at.is_none() {
        if let Some(key) = current {
            tx.execute("DELETE FROM reminders WHERE id=?1", [key])?;
        }
    } else {
        write(tx, &Reminder {
            id: current.unwrap_or_else(id),
            application_id: app.id.clone(),
            title: if title.trim().is_empty() { "跟进申请".into() } else { title },
            due_at,
            completed: false,
        })?;
    }
    sync_next(tx, app)
}

pub(crate) fn current_id(conn: &Connection, app: &Application) -> Result<Option<String>> {
    conn.query_row(
        "SELECT id FROM reminders WHERE application_id=?1 AND completed=0
         AND title=?2 AND due_at IS ?3 ORDER BY rowid LIMIT 1",
        params![app.id, app.next_action, app.due_at],
        |r| r.get(0),
    ).optional().map_err(Into::into)
}

fn write(tx: &Connection, item: &Reminder) -> Result<()> {
    text(&item.title, "待办内容", true, 2000)?;
    if let Some(due) = &item.due_at {
        reminder_time(due)?;
    }
    tx.execute(
        "INSERT INTO reminders (id, application_id, title, due_at, completed)
         VALUES (?1,?2,?3,?4,?5) ON CONFLICT(id) DO UPDATE SET
         application_id=excluded.application_id, title=excluded.title,
         due_at=excluded.due_at, completed=excluded.completed",
        params![item.id, item.application_id, item.title, item.due_at, item.completed],
    )?;
    Ok(())
}

fn sync_next(tx: &Connection, app: &mut Application) -> Result<()> {
    (app.next_action, app.due_at) = first(tx, &app.id)?.unwrap_or_default();
    Ok(())
}

fn record(
    tx: &Connection,
    op: &str,
    app: &mut Application,
    kind: &str,
    item: &Reminder,
) -> Result<()> {
    sync_next(tx, app)?;
    app.revision += 1;
    app.updated_at = now();
    save_application(tx, app)?;
    event(tx, app, op, kind, app.updated_at.clone(), serde_json::to_value(item)?)
}

fn owned(tx: &Connection, key: &str, owner: &str) -> Result<Reminder> {
    tx.query_row(
        "SELECT title, due_at, completed FROM reminders WHERE id=?1 AND application_id=?2",
        params![key, owner],
        |r| Ok(Reminder {
            id: key.into(),
            application_id: owner.into(),
            title: r.get(0)?,
            due_at: r.get(1)?,
            completed: r.get(2)?,
        }),
    ).optional()?.ok_or_else(|| AppError::invalid("此申请没有这项待办，请刷新后重试。"))
}

pub(super) fn save(
    tx: &Connection,
    op: &str,
    mut app: Application,
    mut item: Reminder,
    is_new: bool,
    move_to: Option<ReminderTarget>,
) -> Result<Value> {
    let previous = if is_new { None } else { Some(owned(tx, &item.id, &app.id)?) };
    let kind = if let Some(target) = move_to {
        if is_new || target.id == app.id {
            return Err(AppError::invalid("请选择有效的待办所属申请。"));
        }
        let destination = read_application(tx, &target.id, target.expected_revision)?;
        item.application_id = destination.id.clone();
        write(tx, &item)?;
        record(tx, op, &mut app, "reminder_moved", &item)?;
        app = destination;
        "reminder_added"
    } else {
        write(tx, &item)?;
        match previous {
            None => "reminder_added",
            Some(old) if !old.completed && item.completed => "reminder_completed",
            Some(old) if old.completed && !item.completed => "reminder_reopened",
            _ => "reminder_updated",
        }
    };
    if app.stage == Stage::Closed {
        return Err(AppError::invalid("请先重新开启申请，再修改待办。"));
    }
    record(tx, op, &mut app, kind, &item)?;
    Ok(json!({"reminderId": item.id, "applicationId": app.id, "revision": app.revision}))
}

pub(super) fn remove(
    tx: &Connection,
    op: &str,
    mut app: Application,
    key: &str,
) -> Result<Value> {
    let item = owned(tx, key, &app.id)?;
    tx.execute("DELETE FROM reminders WHERE id=?1", [key])?;
    record(tx, op, &mut app, "reminder_removed", &item)?;
    Ok(json!({"applicationId": app.id, "revision": app.revision}))
}
