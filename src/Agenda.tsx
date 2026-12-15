import { Fragment, useEffect, useRef } from "react";
import { Icon, IconButton } from "./Icons";
import { type AgendaItem, type JobEntry, dayLabel, shiftDay, shortDay, weekOf } from "./schedule";
import { STAGES } from "./types";
import { Dialog } from "./ui";

type Props = {
  items: AgendaItem[];
  today: string;
  day: string;
  folded: boolean;
  all: boolean;
  busy: boolean;
  error: string;
  filtered: boolean;
  clear: () => void;
  onDay: (value: string) => void;
  onFold: () => void;
  onAll: (value: boolean) => void;
  onSelect: (entry: JobEntry) => void;
  onEdit: (item?: AgendaItem) => void;
  onToggle: (item: AgendaItem) => void;
};

function itemKey(item: AgendaItem) {
  return (item.round ? "round-" : "task-") + item.id;
}

export function Agenda({
  items,
  day,
  today,
  all,
  busy,
  error,
  folded,
  filtered,
  clear,
  onDay,
  onFold,
  onAll,
  onToggle,
  onSelect,
  onEdit,
}: Props) {
  const entries = items.filter((item) => item.day === day);
  const active = items.filter((item) => !item.completed);
  const done = items.filter((item) => item.completed);
  const dots = new Set(active.map((item) => item.day));
  const week = weekOf(day);
  const lines = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (lines.current) lines.current.scrollTop = 0;
  }, [day]);

  function row(item: AgendaItem, wide = false) {
    const { job, app } = item.entry;
    const name = `${job.company} · ${item.title}`;
    return (
      <div key={itemKey(item)} className={`reminder-row ${app.stage}${item.completed ? " is-done" : ""}`}>
        <button
          className="reminder-check"
          role="checkbox"
          aria-checked={item.completed}
          disabled={busy}
          aria-label={(item.completed ? "恢复" : "完成") + name}
          title={item.completed ? "恢复待办" : item.round ? "标记此轮面试已完成" : "标记完成"}
          onClick={() => onToggle(item)}
        >
          <Icon name="check" size={12} weight={2.4} />
        </button>
        <button
          className="reminder-open"
          onClick={() => onSelect(item.entry)}
          title={name + " · " + job.title}
        >
          <time dateTime={item.dueAt ?? undefined}>{item.time || (item.day ? "全天" : "未定")}</time>
          <i className="dot" />
          <span className="col">
            <strong>{name}</strong>
            {wide && (
              <small>
                {job.title}
                {item.round && " · 面试轮次"}
              </small>
            )}
          </span>
          {wide && <span className="stage-label">{STAGES[app.stage]}</span>}
        </button>
        <IconButton
          label={(item.round ? "编辑面试轮次 " : "编辑待办 ") + item.title}
          icon="edit"
          size={14}
          onClick={() => onEdit(item)}
          disabled={busy}
        />
      </div>
    );
  }

  function groups(list: AgendaItem[]) {
    return list.map((item, i) => (
      <Fragment key={itemKey(item)}>
        {item.day !== list[i - 1]?.day && (
          <h3 className="day-heading">
            {!item.day ? (
              "时间未定"
            ) : (
              <>
                {item.day === today || item.day === shiftDay(today, 1)
                  ? dayLabel(item.day, today) + "　"
                  : ""}
                {item.day.replaceAll("-", ".")}
                {item.day < today && !item.completed && <small>已过期</small>}
              </>
            )}
          </h3>
        )}
        {row(item, true)}
      </Fragment>
    ));
  }

  return (
    <section className="agenda-paper" aria-label="待办日程">
      <div className="row schedule-head">
        <button
          className="fold-agenda"
          onClick={onFold}
          aria-expanded={!folded}
          title={folded ? "展开待办日程" : "收起待办日程"}
        >
          <Icon name="cal" size={17} />
          <h2>待办日程</h2>
          <span>{entries.filter((i) => !i.completed).length}</span>
          <Icon name={folded ? "up" : "down"} size={13} />
        </button>
        <span className="spacer" />
        <button className="go-today" title="回到今天" aria-label="回到今天" onClick={() => onDay(today)}>
          {today === day ? "今天 · " : ""}
          {shortDay(day)}
        </button>
        <IconButton icon="plus" label="添加待办" onClick={() => onEdit()} disabled={busy} />
        <IconButton icon="upRight" label="查看全部日程" onClick={() => onAll(true)} />
      </div>
      {!folded && (
        <>
          <div className="date-run">
            <IconButton icon="left" label="上一周" size={14} onClick={() => onDay(shiftDay(day, -7))} />
            {week.map((d, i) => {
              const title = `${d} 星期${"一二三四五六日"[i]}`;
              return (
                <button
                  key={d}
                  aria-label={title}
                  title={title}
                  aria-pressed={d === day}
                  onClick={() => onDay(d)}
                  className={`${d === day ? "picked" : ""} ${d === today ? "is-today" : ""} ${dots.has(d) ? "has-task" : ""}`}
                >
                  <span>{"一二三四五六日"[i]}</span>
                  <b>{Number(d.slice(-2))}</b>
                </button>
              );
            })}
            <IconButton icon="right" label="下一周" size={14} onClick={() => onDay(shiftDay(day, 7))} />
          </div>
          <div className="agenda-lines" ref={lines}>
            {entries.length ? (
              entries.map((entry) => row(entry))
            ) : (
              <button className="no-plans" onClick={() => onEdit()} disabled={busy}>
                <Icon name="plus" size={15} />
                {shortDay(day)} 暂无安排，添加待办
              </button>
            )}
          </div>
        </>
      )}
      {all && (
        <Dialog
          title="待办日程"
          busy={busy}
          onCancel={() => onAll(false)}
          actions={
            <>
              {filtered && (
                <button className="secondary" onClick={clear}>
                  清除筛选
                </button>
              )}
              <button className="primary" disabled={busy} onClick={() => onEdit()}>
                <Icon name="plus" />
                添加待办
              </button>
            </>
          }
        >
          <div className="agenda-all">
            <p className="agenda-total">
              待办 {active.length} 项　·　已完成 {done.length} 项{filtered && "　·　当前搜索和日期范围"}
            </p>
            {error && (
              <p role="alert" className="notice error">
                {error}
              </p>
            )}
            {active.length ? groups(active) : <p className="empty">当前范围内没有待办</p>}
            {!!done.length && (
              <>
                <h3 className="agenda-done">已完成</h3>
                {groups(done)}
              </>
            )}
          </div>
        </Dialog>
      )}
    </section>
  );
}
