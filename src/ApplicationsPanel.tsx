import { useEffect, useMemo, useRef, useState } from "react";
import { errorOf, mutate } from "./api";
import { Agenda } from "./Agenda";
import { ApplicationEditor, type Editor } from "./ApplicationEditor";
import { filterApplications, stageCounts, type Filters } from "./dashboard";
import { Icon, IconButton, type IconName } from "./Icons";
import { CompanyMark, JobDetails } from "./JobDetails";
import { Postmark } from "./Postmark";
import {
  agenda,
  dayLabel,
  dayOf,
  indexJobs,
  toggleMutation,
  when,
  type AgendaItem,
  type JobEntry,
} from "./schedule";
import { STAGES, type Stage, type Workspace } from "./types";
import { Dialog, Field } from "./ui";

interface Props {
  workspace: Workspace;
  reload: () => Promise<Workspace>;
  notify: (message: string, error?: boolean) => void;
  onDirty: (dirty: boolean) => void;
  visible: boolean;
  navigation: { id: string; name: string; icon: IconName }[];
  onNavigate: (id: string) => void;
  onPrepare: (id: string) => void;
}

const initial: Filters = { query: "", stage: "", dateField: "createdAt", from: "", to: "" };

export function ApplicationsPanel({
  workspace,
  reload,
  notify,
  onDirty,
  visible,
  navigation,
  onNavigate,
  onPrepare,
}: Props) {
  const { state } = workspace;
  const [filters, setFilters] = useState(initial);
  const [order, setOrder] = useState("default");
  const [selectedId, setSelectedId] = useState("");
  const [showList, setShowList] = useState(true);
  const [editor, setEditor] = useState<Editor | null>(null);
  const [popup, setPopup] = useState<"find" | "help" | "filters" | "empty" | null>(null);
  const [find, setFind] = useState("");
  const [today, setToday] = useState(() => dayOf(new Date()));
  const [calendar, setCalendar] = useState<string | null>(null);
  const [folded, setFolded] = useState(false);
  const [all, setAll] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const search = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const day = calendar ?? today;

  // 日期随系统本地日历更新。用户主动查看的其它日期不随午夜跳转。
  useEffect(() => {
    if (!visible) return;
    const tick = () => setToday(dayOf(new Date()));
    tick();
    const timer = window.setInterval(tick, 30_000);
    window.addEventListener("focus", tick);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", tick);
    };
  }, [visible]);

  const entries = useMemo(() => indexJobs(state), [state]);
  const { rows, next } = useMemo(() => agenda(state, entries), [state, entries]);
  const jobs = useMemo(() => Array.from(entries.values()).reverse(), [entries]);
  const { query, from, to, dateField, stage } = filters;
  // 选择阶段只改变列表。七个计数和日程共享关键字及日期范围。
  const scope = useMemo(
    () => filterApplications(state, { query, from, to, dateField, stage: "" }),
    [state, query, from, to, dateField],
  );
  const ids = new Set(scope.map((app) => app.id));
  const items = rows.filter((item) => ids.has(item.applicationId));
  const matches = jobs.filter(({ app }) => ids.has(app.id) && (!stage || app.stage === stage));
  if (order === "due") {
    const rank = new Map(Array.from(next.keys(), (id, i) => [id, i]));
    matches.sort((a, b) => (rank.get(a.app.id) ?? next.size) - (rank.get(b.app.id) ?? next.size));
  } else if (order === "createdAt" || order === "updatedAt") {
    matches.sort((a, b) => Date.parse(b.app[order]) - Date.parse(a.app[order]));
  }
  const counts = stageCounts(scope);
  const submitted = scope.filter((a) => a.confirmedSubmittedAt).length;
  const selected = matches.find(({ app }) => app.id === selectedId) ?? matches[0];
  const index = matches.indexOf(selected);
  const filtered = !!(from || to || query);
  const pending = items.filter((item) => !item.completed);
  const hasDue = pending.some((item) => item.day && item.day <= today);

  function reset() {
    setFilters(initial);
    setOrder("default");
  }
  function select(entry: JobEntry) {
    if (!ids.has(entry.app.id)) reset();
    else if (stage && entry.app.stage !== stage) setFilters({ ...filters, stage: "" });
    setSelectedId(entry.app.id);
    setPopup(null);
    setAll(false);
    setShowList(false);
  }
  function setDay(value: string) {
    setCalendar(value === today ? null : value);
    setFolded(false);
  }
  function step(delta: number) {
    const target = matches[index + delta];
    if (target) select(target);
  }
  function openSearch() {
    setFind("");
    setPopup("find");
  }
  function create() {
    setPopup(null);
    setAll(false);
    setEditor({ kind: "create" });
  }
  function reminder(item?: AgendaItem) {
    if (item?.round) {
      setEditor({ kind: "round", entry: item.entry, round: item.round });
      return;
    }
    const choices = jobs.filter((entry) => entry.app.stage !== "closed");
    const entry = item?.entry ?? (selected && selected.app.stage !== "closed" ? selected : choices[0]);
    if (!entry) {
      setPopup("empty");
      return;
    }
    setEditor({ kind: "reminder", item, entry, choices, day });
  }
  async function saved(id: string, message: string, date?: string | null) {
    const result = await reload();
    const updated = result.state.applications.find((a) => a.id === id);
    if (!filterApplications(result.state, { ...filters, stage: "" }).some((a) => a.id === id)) reset();
    else if (stage && updated?.stage !== stage) setFilters({ ...filters, stage: "" });
    if (date) setDay(date);
    if (date === null) setAll(true);
    setSelectedId(id);
    setShowList(false);
    setEditor(null);
    setError("");
    notify(message);
  }
  async function toggle(item: AgendaItem) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await mutate(state, toggleMutation(item));
      await reload();
    } catch (e) {
      if (all) setError(errorOf(e).message);
      else notify(errorOf(e).message, true);
    } finally {
      setBusy(false);
    }
  }
  useEffect(() => {
    list.current?.querySelector(".selected")?.scrollIntoView({ block: "nearest" });
  }, [selected?.app.id, visible, showList, folded]);
  useEffect(() => {
    if (!visible) return;
    function keyboard(e: KeyboardEvent) {
      if (document.querySelector("dialog[open]") || e.isComposing || e.defaultPrevented) return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        openSearch();
        return;
      }
      if (
        e.metaKey ||
        e.ctrlKey ||
        e.altKey ||
        (e.target instanceof HTMLElement && e.target.closest("input,select,textarea,[contenteditable]"))
      )
        return;
      if (e.key === "/") {
        e.preventDefault();
        setShowList(true);
        requestAnimationFrame(() => search.current?.focus());
      }
      if (e.key === "?") setPopup("help");
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        step(e.key === "ArrowUp" ? -1 : 1);
      }
    }
    window.addEventListener("keydown", keyboard);
    return () => window.removeEventListener("keydown", keyboard);
  });
  const keyword = find.trim().toLocaleLowerCase();
  const commands = navigation.slice(1).filter((item) => item.name.toLocaleLowerCase().includes(keyword));
  const results = jobs
    .filter(({ job }) =>
      [job.company, job.title, job.city, job.batch, job.channel, job.jobCode]
        .join(" ")
        .toLocaleLowerCase()
        .includes(keyword),
    )
    .slice(0, 30);

  return (
    <div className={`correspondence ${showList ? "show-list" : ""}`}>
      <section className="mail-box" aria-label="申请列表">
        <div className="mail-head">
          <div className="row mast">
            <strong>Super-Offer</strong>
            <span className="spacer" />
            {selected && (
              <IconButton
                icon="panel"
                className="small-screen"
                label="查看选中岗位"
                onClick={() => setShowList(false)}
              />
            )}
            <IconButton icon="search" label="搜索岗位或功能" onClick={openSearch} />
            <IconButton
              icon="bell"
              label={`全部日程，${pending.length} 项待办`}
              className={hasDue ? "has-due" : ""}
              onClick={() => setAll(true)}
            />
          </div>
          <div className="block-head">
            <h1>投递手记</h1>
            <span className="spacer" />
            <button className="primary" onClick={create}>
              <Icon name="plus" size={16} />
              新增申请
            </button>
          </div>
          <div className="paper-count">
            共 <b>{scope.length}</b> 份申请
            <i />
            已确认投递 <b>{submitted}</b> 份
          </div>
          <div className="mail-summary" role="group" aria-label="投递进展">
            {Object.entries(STAGES).map(([key, label]) => (
              <button
                key={key}
                className={stage === key ? "chosen" : ""}
                aria-pressed={stage === key}
                title={stage === key ? "查看全部阶段" : "只看" + label + "的申请"}
                onClick={() => setFilters({ ...filters, stage: stage === key ? "" : key })}
              >
                <b>{counts[key as Stage]}</b>
                <span>{label}</span>
              </button>
            ))}
          </div>
          <div className="row mail-filters">
            <label className="searchfield">
              <Icon name="search" size={16} />
              <input
                ref={search}
                type="search"
                aria-label="搜索公司、岗位、城市、渠道或批次"
                placeholder="搜索公司或岗位"
                value={query}
                onChange={(e) => setFilters({ ...filters, query: e.target.value })}
              />
            </label>
            <IconButton
              icon="filter"
              label="筛选与排序"
              className={filtered || stage || order !== "default" ? "on" : ""}
              onClick={() => setPopup("filters")}
            />
          </div>
          {(filtered || stage) && (
            <div className="row result-meta">
              <small>匹配 {matches.length} 份</small>
              <button className="filter-chip" onClick={reset} title="清除筛选">
                <span className="cut">
                  {[STAGES[stage as Stage], (from || to) && "日期范围", query].filter(Boolean).join(" · ")}
                </span>
                <Icon name="close" size={13} />
              </button>
            </div>
          )}
        </div>
        <div className="mail-list" ref={list}>
          {matches.map(({ app, job }) => {
            const item = next.get(app.id);
            const active = selected?.app.id === app.id;
            const info = item
              ? when(item, today)
              : app.confirmedSubmittedAt
                ? dayLabel(dayOf(app.confirmedSubmittedAt), today) + " 已投"
                : "未确认";
            return (
              <button
                className={`mail-item ${active ? "selected" : ""}`}
                key={app.id}
                aria-pressed={active}
                onClick={() => select(entries.get(app.id)!)}
                title={job.company + " · " + job.title}
              >
                <CompanyMark company={job.company} />
                <span className="col">
                  <strong>{job.company}</strong>
                  <small>{job.title}</small>
                </span>
                <span className={`col mail-right ${app.stage}`}>
                  <span className="mail-stage">
                    <i className="dot" />
                    {STAGES[app.stage]}
                  </span>
                  <small title={info}>{info}</small>
                </span>
              </button>
            );
          })}
          {!matches.length && (
            <div className="empty-list">
              <Icon name="inbox" size={25} />
              <span>{jobs.length ? "没有匹配的申请" : "收藏的岗位会显示在这里"}</span>
              {(filtered || stage) && <button onClick={reset}>清除筛选</button>}
            </div>
          )}
        </div>
        <Agenda
          items={items}
          today={today}
          day={day}
          folded={folded}
          all={all}
          busy={busy}
          error={error}
          filtered={filtered}
          clear={reset}
          onDay={setDay}
          onFold={() => setFolded(!folded)}
          onAll={(v) => {
            setAll(v);
            setError("");
          }}
          onSelect={select}
          onEdit={reminder}
          onToggle={toggle}
        />
        <div className="mail-base">
          <span className="row" title={workspace.dataDirectory}>
            <Icon name="shield" size={15} />
            本地工作区
          </span>
          <IconButton label="键盘快捷键" icon="keyboard" onClick={() => setPopup("help")} />
        </div>
      </section>

      {selected ? (
        <JobDetails
          key={selected.app.id}
          entry={selected}
          state={state}
          today={today}
          next={next.get(selected.app.id)}
          hasPrevious={index > 0}
          hasNext={index + 1 < matches.length}
          onStep={step}
          onEdit={setEditor}
          onReminder={reminder}
          onPrepare={onPrepare}
          onList={() => setShowList(true)}
        />
      ) : (
        <section className="paper-work empty-letter">
          <IconButton
            icon="inbox"
            className="small-screen"
            label="返回申请列表"
            onClick={() => setShowList(true)}
          />
          <Postmark date={today} />
          <h2>{jobs.length ? "换个条件找找看" : "从一个心仪的岗位开始"}</h2>
          <p>{jobs.length ? "清除筛选，即可看到全部申请。" : "先收藏岗位，再安排投递时间和面试日程。"}</p>
          {jobs.length ? (
            <button className="secondary" onClick={reset}>
              查看全部申请
            </button>
          ) : (
            <button className="primary" onClick={create}>
              <Icon name="plus" />
              记录第一份申请
            </button>
          )}
        </section>
      )}

      {editor && (
        <ApplicationEditor
          editor={editor}
          state={state}
          onDirty={onDirty}
          close={() => setEditor(null)}
          saved={saved}
        />
      )}
      {popup === "empty" && (
        <Dialog
          title="添加待办"
          onCancel={() => setPopup(null)}
          actions={
            <button className="primary" onClick={create}>
              新增申请
            </button>
          }
        >
          <p>先添加一份进行中的申请，就能为它安排待办。</p>
        </Dialog>
      )}
      {popup === "filters" && (
        <Dialog
          title="筛选与排序"
          onCancel={() => setPopup(null)}
          actions={
            <>
              <button
                className="secondary"
                onClick={() => {
                  reset();
                  setPopup(null);
                }}
              >
                清除筛选
              </button>
              <button className="primary" form="job-filters" type="submit">
                应用筛选
              </button>
            </>
          }
        >
          <form
            className="form-grid"
            id="job-filters"
            onSubmit={(event) => {
              event.preventDefault();
              const data = new FormData(event.currentTarget);
              const from = String(data.get("from")),
                to = String(data.get("to"));
              const end = event.currentTarget.elements.namedItem("to") as HTMLInputElement;
              end.setCustomValidity(from && to && to < from ? "截止日期不能早于起始日期" : "");
              if (!end.reportValidity()) return;
              setFilters({
                query: String(data.get("query")),
                dateField: data.get("dateField") as Filters["dateField"],
                stage: String(data.get("stage")),
                from,
                to,
              });
              setOrder(String(data.get("order")));
              setPopup(null);
            }}
            onChange={(e) =>
              (e.currentTarget.elements.namedItem("to") as HTMLInputElement).setCustomValidity("")
            }
          >
            <div className="full-width">
              <Field label="关键词">
                <input
                  autoFocus
                  type="search"
                  name="query"
                  defaultValue={query}
                  placeholder="公司、岗位、城市、渠道、批次或岗位编号"
                />
              </Field>
            </div>
            <Field label="阶段筛选">
              <select name="stage" defaultValue={stage}>
                <option value="">全部阶段</option>
                {Object.entries(STAGES).map(([key, label]) => (
                  <option key={key} value={key}>
                    {label}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="排序方式">
              <select name="order" defaultValue={order}>
                <option value="default">默认顺序</option>
                <option value="createdAt">最新创建优先</option>
                <option value="updatedAt">最近更新优先</option>
                <option value="due">最近待办优先</option>
              </select>
            </Field>
            <div className="full-width">
              <Field label="日期筛选口径">
                <select name="dateField" defaultValue={dateField}>
                  <option value="createdAt">创建日期</option>
                  <option value="confirmedSubmittedAt">确认提交日期</option>
                </select>
              </Field>
            </div>
            <Field label="起始日期">
              <input name="from" type="date" defaultValue={from} />
            </Field>
            <Field label="截止日期">
              <input name="to" type="date" defaultValue={to} />
            </Field>
          </form>
        </Dialog>
      )}
      {popup === "find" && (
        <Dialog
          title="搜索岗位或功能"
          onCancel={() => setPopup(null)}
          actions={
            <button className="secondary" onClick={() => setPopup(null)}>
              关闭
            </button>
          }
        >
          <input
            type="search"
            autoFocus
            aria-label="搜索岗位或功能"
            placeholder="输入公司、岗位或功能名称"
            value={find}
            onChange={(e) => setFind(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.nativeEvent.isComposing)
                e.currentTarget.parentElement
                  ?.querySelector<HTMLButtonElement>(".find-results button")
                  ?.click();
            }}
          />
          <div className="find-results">
            {results.map((entry) => (
              <button key={entry.app.id} onClick={() => select(entry)}>
                <CompanyMark company={entry.job.company} />
                <span className="cut">
                  {entry.job.company} · {entry.job.title}
                </span>
                <span className="spacer" />
                {STAGES[entry.app.stage]}
              </button>
            ))}
            {commands.map((item) => (
              <button
                key={item.id}
                onClick={() => {
                  setPopup(null);
                  onNavigate(item.id);
                }}
              >
                <Icon name={item.icon} />
                {item.name}
              </button>
            ))}
            {!results.length && !commands.length && <p className="muted">没有匹配的岗位或功能</p>}
          </div>
        </Dialog>
      )}
      {popup === "help" && (
        <Dialog
          title="键盘快捷键"
          onCancel={() => setPopup(null)}
          actions={
            <button className="primary" onClick={() => setPopup(null)}>
              知道了
            </button>
          }
        >
          <div className="shortcut-list">
            {[
              ["搜索岗位或功能", "Ctrl / ⌘ + K"],
              ["搜索申请", "/"],
              ["切换申请", "↑ ↓"],
              ["关闭对话框", "Esc"],
              ["查看快捷键", "?"],
            ].map(([name, key]) => (
              <p key={name}>
                {name}
                <kbd>{key}</kbd>
              </p>
            ))}
          </div>
        </Dialog>
      )}
    </div>
  );
}
