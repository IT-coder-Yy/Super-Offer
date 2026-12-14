import { useCallback, useEffect, useRef, useState } from "react";
import { errorOf, request } from "./api";
import type { Fields, Profile } from "./types";
import type { S3PanelProps } from "./s3-types";
import type { BusinessLink, PracticeOrigin } from "./s4-types";
import { Field, formatDate } from "./ui";
import { Icon, IconButton } from "./Icons";
import "./knowledge.css";

interface Summary {
  id: string;
  questionId: string;
  group: string;
  tag: string;
  prompt: string;
  hasNotes?: boolean;
  hasLearning?: boolean;
}
interface Question extends Summary {
  answer: string;
  followUp: string;
  followUpAnswer: string;
  pitfall: string;
  scope: string;
  sourceTitle: string;
  sourceUrl: string;
  reviewedOn: string;
}
interface Note {
  id: string;
  noteId: string;
  questionVersionId: string;
  body: string;
  previousVersionId: string | null;
  savedAt: string;
  origin: PracticeOrigin;
  link: BusinessLink;
}
interface LearningRecord {
  id: string;
  questionVersionId: string;
  activity: "studied" | "practice";
  savedAt: string;
  origin: PracticeOrigin;
  link: BusinessLink;
}
interface Detail {
  question: Question;
  versions: Question[];
  notes: Note[];
  records: LearningRecord[];
  revision: number;
}
interface SessionOption {
  id: string;
  applicationId: string | null;
  role: string;
  createdAt: string;
}
interface Catalog {
  questions: Summary[];
  sessions: SessionOption[];
  revision: number;
}
interface Binding {
  id: string;
  kind: "note" | "studied" | "practice";
  origin: PracticeOrigin;
  prompt: string;
  sessionId: string | null;
}
interface Source {
  reportId: string;
  sessionId: string;
  applicationId: string | null;
  weakness: { title: string; practicePrompt: string } | null;
  bindings: Binding[];
}
type QuestionOrigin = PracticeOrigin & { questionVersionId: string };
interface Draft {
  body: string;
  base: string | null;
  origin: QuestionOrigin;
  link: BusinessLink;
}
type Props = S3PanelProps & {
  visible?: boolean;
  origin: PracticeOrigin | null;
  onPractice: (origin: PracticeOrigin, applicationId?: string | null) => void;
  onOpenReport: (reportId: string) => void;
  onOpenSession: (sessionId: string) => void;
};

export function KnowledgePanel(props: Props) {
  return <KnowledgeWorkspace key={props.workspace.state.datasetId} {...props} />;
}

function matchesTopic(item: Summary, text: string) {
  const term = text.toLowerCase();
  return [item.prompt, item.tag, item.group].some((value) => value.toLowerCase().includes(term));
}

function ResumeReview({
  profiles,
  questions,
  search,
}: {
  profiles: Profile[];
  questions: Summary[];
  search: (word: string, id?: string, drill?: boolean) => void;
}) {
  const [id, setId] = useState("");
  const profile = profiles.find((p) => p.id === id);
  const version = profile?.versions.find((v) => v.id === profile.currentVersionId);
  const data = version?.data;
  const topics = data
    ? [
        data.skills.technical,
        ...data.projects.map((p) => p.technology),
        ...data.computerSkills.map((s) => s.name),
        ...data.education.map((e) => e.courses),
      ]
        .filter(Boolean)
        .join(" ")
        .split(/[\s,，、;；|｜/（）()]+/)
        .map((word) => word.replace(/^(?:熟悉|熟练掌握|掌握|了解|精通)/, ""))
    : [];
  const keywords = [...new Set(topics)].filter(
    (word) => word.length > 1 && questions.some((q) => matchesTopic(q, word)),
  );
  const related = questions.filter((q) => keywords.some((word) => matchesTopic(q, word)));
  const excerpt = (entry: Fields, labels: Fields) =>
    Object.entries(labels)
      .filter(([key]) => entry[key]?.trim())
      .map(([key, label]) => `${label} · ${entry[key]}`)
      .join("\n");
  const cards = data
    ? [
        ...data.projects.map((p) => [
          `${p.name || "这个项目"}里，你做了什么？用了哪些技术？结果如何？`,
          excerpt(p, {
            description: "介绍",
            role: "角色",
            technology: "技术栈",
            contribution: "个人贡献",
            results: "项目成果",
          }),
        ]),
        ...data.experience.map((e) => [
          `在${e.company || "这段经历"}中承担了什么工作？有什么成果？`,
          excerpt(e, { title: "职位", responsibilities: "工作内容", achievements: "工作成果" }),
        ]),
        ...data.answers.map((a) => [a.question, a.answer]),
      ].filter(([prompt, answer]) => prompt?.trim() && answer?.trim())
    : [];
  return (
    <>
      <Field label="按简历复习">
        <select
          value={profile?.id ?? ""}
          onChange={(e) => {
            setId(e.target.value);
            search("");
          }}
        >
          <option value="">选择档案</option>
          {profiles.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
      </Field>
      {version && (
        <section key={version.id} className="resume-review" aria-label="简历自测">
          <small>当前档案版本 · 仅在本机查看。先试着回答，再展开核对原文。</small>
          {cards.map(([prompt, answer], i) => (
            <details key={i}>
              <summary>{prompt}</summary>
              <p className="knowledge-verbatim">{answer}</p>
            </details>
          ))}
          {!cards.length && <p>在个人档案补充项目、工作经历或自定义问答后可自测。</p>}
          {related.length > 0 && (
            <div className="knowledge-actions">
              <button onClick={() => search(keywords.join("、"), related[0].id, true)}>
                连练相关题（{related.length}）
              </button>
              {keywords.map((word) => (
                <button
                  key={word}
                  onClick={() => search(word, related.find((q) => matchesTopic(q, word))?.id)}
                >
                  搜题 · {word}
                </button>
              ))}
            </div>
          )}
        </section>
      )}
    </>
  );
}

function KnowledgeWorkspace({workspace, reload, notify, onDirty, visible = true, origin, onPractice, onOpenReport, onOpenSession}: Props) {
  const datasetId = workspace.state.datasetId;
  const call = useCallback(<T,>(command: Record<string, unknown>) =>
    request<T>("knowledge", {datasetId, command}), [datasetId]);
  const [catalog, setCatalog] = useState<Catalog>({questions: [], sessions: [], revision: 0});
  const [group, setGroup] = useState("");
  const [tag, setTag] = useState("");
  const [filter, setFilter] = useState("");
  const [progress, setProgress] = useState("");
  const [selected, setSelected] = useState("");
  const [selfTest, setSelfTest] = useState(false);
  const [revealed, setRevealed] = useState(false);
  const [detail, setDetail] = useState<Detail | null>(null);
  const [retry, setRetry] = useState(0);
  const [error, setError] = useState("");
  const [context, setContext] = useState<PracticeOrigin | null>(origin);
  const [loaded, setLoaded] = useState<{context: PracticeOrigin; source: Source | null; error?: string} | null>(null);
  const [selection, setSelection] = useState<{context: PracticeOrigin | null; link: BusinessLink} | null>(null);
  const resolved = loaded?.context === context ? loaded : null;
  const source = resolved?.source ?? null;
  const sourceState = !context?.reportId || source ? "ready" : resolved ? "failed" : "loading";
  const business = selection && selection.context === context ? selection.link
    : source ? {applicationId: source.applicationId, sessionId: source.sessionId} : {};
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [busy, setBusy] = useState(false);
  const writing = useRef(false);
  const pending = useRef<{signature: string; command: Record<string, unknown>} | null>(null);
  const mounted = useRef(false);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);

  useEffect(() => {
    let live = true;
    call<Catalog>({action: "list"}).then((data) => {
      if (!live) return;
      setCatalog(data);
      setSelected((current) => current || data.questions[0]?.id || "");
    }).catch((cause) => { if (live) setError(errorOf(cause).message); });
    return () => { live = false; };
  }, [call, retry, workspace.state.revision]);

  useEffect(() => {
    setContext(origin);
    if (origin?.questionVersionId) {
      setGroup(""); setTag(""); setFilter(""); setProgress(""); setSelected(origin.questionVersionId);
    }
  }, [origin]);

  useEffect(() => {
    let live = true;
    if (!visible || !context?.reportId) return;
    call<Source>({action: "source", origin: context}).then((data) => {
      if (live) setLoaded({context, source: data});
    }).catch((cause) => {
      if (live) setLoaded(previous => ({context, source: previous?.context === context ? previous.source : null, error: errorOf(cause).message}));
    });
    return () => { live = false; };
  }, [call, context, retry, visible, workspace.state.revision]);

  useEffect(() => { setRevealed(false); }, [selected]);
  useEffect(() => {
    if (!selected) return;
    let live = true;
    call<Detail>({action: "detail", questionVersionId: selected}).then((data) => {
      if (live) { setDetail(data); setError(""); }
    }).catch((cause) => { if (live) setError(errorOf(cause).message); });
    return () => { live = false; };
  }, [call, selected, retry, workspace.state.revision]);

  const dirty = Object.keys(drafts).length > 0;
  useEffect(() => { onDirty(dirty); }, [dirty, onDirty]);
  useEffect(() => () => onDirty(false), [onDirty]);
  const current = detail?.question.id === selected ? detail : null;
  const q = current?.question;
  const latest = current?.notes[0];
  const anchoredNote = current?.notes.find(n => n.id === context?.noteVersionId);
  const questionOrigin: QuestionOrigin = {
    questionVersionId: selected, reportId: context?.reportId ?? null, weaknessIndex: context?.weaknessIndex ?? null,
    correctionId: context?.correctionId ?? null, noteVersionId: anchoredNote?.id ?? null,
  };
  const draftKey = JSON.stringify(questionOrigin);
  const draft = drafts[draftKey];
  const newDraft = (): Draft => ({body: latest?.body ?? "", base: latest?.id ?? null, origin: questionOrigin, link: business});
  const groups = [...new Set(catalog.questions.map(item => item.group))];
  const tags = [...new Set(catalog.questions.filter(item => !group || item.group === group).map(item => item.tag))];
  const terms = filter.split("、").map(t => t.trim()).filter(Boolean);
  const filtered = catalog.questions.filter(item =>
    (!group || item.group === group) && (!tag || item.tag === tag) &&
    (!progress || (progress === "notes" ? item.hasNotes : item.hasLearning)) &&
    (!terms.length || terms.some(t => item.questionId.toLowerCase().includes(t.toLowerCase()) || matchesTopic(item, t))));
  const position = filtered.findIndex(item => item.questionId === q?.questionId);
  const directory = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (visible) directory.current?.querySelector(".chosen")?.scrollIntoView({ block: "nearest" });
  }, [visible, selected, position]);
  const currentVersion = catalog.questions.find(item => item.questionId === q?.questionId)?.id;
  const removeDraft = (key: string) => setDrafts(all => {
    const copy = {...all}; delete copy[key]; return copy;
  });
  const go = (version: string) => { setSelected(version); setError(""); };
  const sourceLink = (o: PracticeOrigin) => o.reportId && <button onClick={() => onOpenReport(o.reportId!)}>
    {o.weaknessIndex != null ? `原报告 · 练习建议 ${o.weaknessIndex + 1}` : "查看原报告"}</button>;
  const applicationName = (id?: string | null) => {
    const app = workspace.state.applications.find(a => a.id === id);
    const job = workspace.state.jobs.find(j => j.id === app?.jobSnapshotId);
    return job ? [job.data.company, job.data.title].filter(Boolean).join(" · ") || "未命名岗位" : "已关联申请";
  };
  const linkLabel = (link: BusinessLink) => [link.applicationId && applicationName(link.applicationId),
    link.interviewId && workspace.state.interviews.find(i => i.id === link.interviewId)?.title].filter(Boolean).join(" / ");
  const updateLink = (link: BusinessLink) => {
    setSelection({context, link});
    if (draft) setDrafts(all => ({...all, [draftKey]: {...draft, link}}));
  };
  const link = draft?.link ?? business;
  const body = draft?.body ?? latest?.body ?? "";
  const stale = !!draft && draft.base !== (latest?.id ?? null);
  function startFromNote(note: Note) {
    const previous = note.link;
    let link = previous;
    if (selection?.context === context) link = business;
    else if (source) {
      // 保存历史笔记时已核验其复练场次。沿用该场次须仍在原薄弱点及更正下。
      const sameScope = note.origin.reportId === source.reportId &&
        (note.origin.weaknessIndex ?? null) === questionOrigin.weaknessIndex &&
        (note.origin.correctionId ?? null) === questionOrigin.correctionId;
      const compatible = (!previous.applicationId || previous.applicationId === source.applicationId) &&
        (!previous.sessionId || previous.sessionId === source.sessionId || sameScope);
      link = compatible ? {...previous, applicationId:source.applicationId, sessionId:previous.sessionId ?? source.sessionId} : business;
    }
    setDrafts(all => ({...all, [draftKey]:{...newDraft(), body:note.body, link}}));
  }
  async function write(action: "save_note" | "mark_studied") {
    if (!current || writing.current || sourceState !== "ready") return;
    const version = current.question.id;
    const data = action === "save_note" && draft
      ? {action, questionVersionId: version, origin: draft.origin, link: draft.link, body: draft.body, previousVersionId: draft.base}
      : {action, questionVersionId: version, origin: questionOrigin, link};
    const signature = JSON.stringify(data);
    const command = pending.current?.signature === signature ? pending.current.command
      : {...data, operationId: crypto.randomUUID(), expectedRevision: Math.max(current.revision, workspace.state.revision)};
    pending.current = {signature, command};
    writing.current = true; setBusy(true);
    try {
      await call(command);
      if (!mounted.current) return;
      pending.current = null;
      if (action === "save_note") removeDraft(draftKey);
      notify(action === "save_note" ? "个人笔记已保存。" : "已记入学习记录。");
      setRetry(n => n + 1);
      await reload();
    } catch (cause) {
      if (!mounted.current) return;
      const err = errorOf(cause);
      if (err.code === "REVISION_CONFLICT") {
        pending.current = null;
        setRetry(n => n + 1);
        void reload().catch(() => {});
      }
      notify(err.message, true);
    } finally {
      writing.current = false; if (mounted.current) setBusy(false);
    }
  }

  return (
    <div className="knowledge-workspace">
      {error && (
        <div role="alert" className="knowledge-alert">
          {error} <button onClick={() => setRetry((n) => n + 1)}>重新读取</button>
        </div>
      )}
      {context?.reportId && (
        <section className="knowledge-context" aria-label="定向学习来源">
          {resolved?.error && (
            <div role="alert" className="knowledge-alert">
              {resolved.error} <button onClick={() => setRetry((n) => n + 1)}>重新读取来源</button>
            </div>
          )}
          <strong>
            {source?.weakness?.title || (sourceState === "loading" ? "读取原报告…" : "来自面试报告")}
          </strong>
          {context.correctionId && <small> · 更正 {context.correctionId}</small>}
          {source?.weakness?.practicePrompt && <p>{source.weakness.practicePrompt}</p>}
          {sourceLink(context)} <button onClick={() => setContext(null)}>结束定向学习</button>
          {!!source?.bindings.length && (
            <details>
              <summary>已关联资料（{source.bindings.length}）</summary>
              {source.bindings.map((b) => (
                <div className="knowledge-actions" key={b.id}>
                  <button
                    onClick={() => {
                      setContext(b.origin);
                      go(b.origin.questionVersionId!);
                    }}
                  >
                    {b.kind === "note" ? "笔记" : b.kind === "practice" ? "复练题" : "已学题目"} · {b.prompt}
                  </button>
                  {b.kind === "practice" && b.sessionId && (
                    <button onClick={() => onOpenSession(b.sessionId!)}>查看这次复练</button>
                  )}
                </div>
              ))}
            </details>
          )}
        </section>
      )}
      {dirty && (
        <div className="knowledge-drafts">
          未保存的笔记
          {Object.entries(drafts).map(([key, { origin: saved }]) => {
            const version = saved.questionVersionId;
            const labels = [
              catalog.questions.find((x) => x.id === version)?.questionId ?? `历史题版 ${version.slice(-8)}`,
              saved.reportId ? `报告 ${saved.reportId.slice(-8)}` : "独立学习",
              saved.weaknessIndex != null && `练习建议 ${saved.weaknessIndex + 1}`,
              saved.correctionId && `更正 ${saved.correctionId.slice(-8)}`,
              saved.noteVersionId && `笔记 ${saved.noteVersionId.slice(-8)}`,
            ];
            return (
              <button
                key={key}
                onClick={() => {
                  setContext(saved);
                  go(version);
                }}
              >
                {labels.filter(Boolean).join(" · ")}
              </button>
            );
          })}
        </div>
      )}
      <div className="knowledge-tools">
        <p className="muted">
          {groups.length} 个知识组　·　{catalog.questions.length} 道内置题
        </p>
        <span className="spacer" />
        {workspace.state.profiles.length > 0 && (
          <ResumeReview
            profiles={workspace.state.profiles}
            questions={catalog.questions}
            search={(word, id, drill) => {
              setGroup("");
              setTag("");
              setProgress("");
              setFilter(word);
              if (drill) {
                setSelfTest(true);
                setRevealed(false);
              }
              if (id) go(id);
            }}
          />
        )}

        <label className="check">
          <input
            type="checkbox"
            checked={selfTest}
            onChange={(e) => {
              setSelfTest(e.target.checked);
              setRevealed(false);
            }}
          />
          先答后看
        </label>
        <button
          className="primary"
          disabled={!current || busy || sourceState !== "ready"}
          onClick={() => onPractice(questionOrigin, link.applicationId)}
        >
          <Icon name="play" size={15} />
          练这道题
        </button>
      </div>
      <div className="switch-strip knowledge-groups" role="group" aria-label="知识组">
        {["", ...groups].map((name) => (
          <button
            key={name}
            aria-pressed={group === name}
            aria-label={name || "全部知识组"}
            onClick={() => {
              setGroup(name);
              setTag("");
              const first = catalog.questions.find((item) => !name || item.group === name);
              if (!filter && !progress && first && name && name !== q?.group) go(first.id);
            }}
          >
            {name || "全部"}
            <small>{catalog.questions.filter((item) => !name || item.group === name).length}</small>
          </button>
        ))}
      </div>
      <div className="knowledge-columns">
        <aside className="knowledge-index" aria-label="题目目录">
          <label className="searchfield">
            <Icon name="search" size={16} />
            <input
              type="search"
              aria-label="查找题目"
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              placeholder="搜索题目或知识点"
            />
          </label>
          <div className="knowledge-filters">
            <select aria-label="能力标签" value={tag} onChange={(e) => setTag(e.target.value)}>
              <option value="">全部标签</option>
              {tags.map((value) => (
                <option key={value}>{value}</option>
              ))}
            </select>
            <select aria-label="我的学习" value={progress} onChange={(e) => setProgress(e.target.value)}>
              <option value="">全部题目</option>
              <option value="notes">有个人笔记</option>
              <option value="learning">有学习记录</option>
            </select>
          </div>
          <p className="muted">{filtered.length} 道题</p>
          <div className="knowledge-questions" ref={directory}>
            {filtered.map((item, i) => (
              <button
                className={item.questionId === q?.questionId ? "chosen" : ""}
                aria-pressed={item.questionId === q?.questionId}
                key={item.id}
                onClick={() => go(item.id)}
              >
                <small>
                  {String(i + 1).padStart(2, "0")}　{item.tag}
                  {item.hasNotes && " · 已记笔记"}
                </small>
                <span>{item.prompt}</span>
              </button>
            ))}
          </div>
        </aside>
        <article className="knowledge-reading" aria-label="题目与个人笔记">
          {!current || !q ? (
            <p className="muted">{selected ? "正在读取题目…" : "从目录选一道题。"}</p>
          ) : (
            <>
              <div className="question-caption">
                <span>{q.tag}</span>
                <small>
                  {q.group}　/　{q.questionId}
                  {q.id !== currentVersion && " · 历史题版"}
                </small>
                <span className="spacer" />
                {position >= 0 && (
                  <>
                    <IconButton
                      icon="left"
                      label="上一题"
                      size={15}
                      disabled={position === 0}
                      onClick={() => go(filtered[position - 1].id)}
                    />
                    <small>
                      {position + 1} / {filtered.length}
                    </small>
                    <IconButton
                      icon="right"
                      label="下一题"
                      size={15}
                      disabled={position + 1 === filtered.length}
                      onClick={() => go(filtered[position + 1].id)}
                    />
                  </>
                )}
              </div>
              <h2>{q.prompt}</h2>
              {current.versions.length > 1 && (
                <Field label="查看题版">
                  <select value={q.id} onChange={(e) => go(e.target.value)}>
                    {current.versions.map((v) => (
                      <option key={v.id} value={v.id}>
                        {v.id === currentVersion ? "当前内置版" : "历史版"} · {v.id.slice(-10)}
                      </option>
                    ))}
                  </select>
                </Field>
              )}
              {position < 0 &&
                (filtered.length > 0 ? (
                  <button className="secondary" onClick={() => go(filtered[0].id)}>
                    查看筛选结果首题
                  </button>
                ) : (
                  <p className="muted">没有匹配的题目，仍显示上一次选择的题目和笔记。</p>
                ))}
              {selfTest && (
                <button className="secondary" onClick={() => setRevealed(!revealed)}>
                  {revealed ? "收起答案" : "查看答案"}
                </button>
              )}
              {(!selfTest || revealed) && (
                <>
                  <h3>简明答案</h3>
                  <p>{q.answer}</p>
                  <h3>追问</h3>
                  <p>{q.followUp}</p>
                  <details key={q.id}>
                    <summary>查看追问解答</summary>
                    <p>{q.followUpAnswer}</p>
                  </details>
                  <h3>常见误区</h3>
                  <p>{q.pitfall}</p>
                  <h3>适用条件与来源</h3>
                  <p>{q.scope}</p>
                  <p>
                    <a href={q.sourceUrl} target="_blank" rel="noreferrer">
                      {q.sourceTitle}
                    </a>{" "}
                    · 核查于 {q.reviewedOn}
                  </p>
                  <p className="muted">
                    原创题文 ©{" "}
                    <a href="https://github.com/IT-coder-Yy/Super-Offer" target="_blank" rel="noreferrer">
                      Super-Offer 贡献者
                    </a>{" "}
                    ·{" "}
                    <a href="https://creativecommons.org/licenses/by/4.0/" target="_blank" rel="noreferrer">
                      CC BY 4.0
                    </a>
                  </p>
                </>
              )}
              {anchoredNote && (
                <section className="knowledge-context">
                  <h3>本场引用的笔记</h3>
                  <small>{formatDate(anchoredNote.savedAt)}</small>
                  <p className="knowledge-verbatim">{anchoredNote.body}</p>
                  {q.id !== anchoredNote.questionVersionId && (
                    <button onClick={() => go(anchoredNote.questionVersionId)}>
                      查看写下这版笔记时的原题
                    </button>
                  )}
                  {anchoredNote.id !== latest?.id && !draft && (
                    <button
                      disabled={busy || sourceState !== "ready"}
                      onClick={() => startFromNote(anchoredNote)}
                    >
                      以此历史笔记为底稿
                    </button>
                  )}
                </section>
              )}
              <fieldset disabled={busy || sourceState !== "ready"}>
                <legend>学习关联</legend>
                <Field label="申请">
                  <select
                    value={link.applicationId || ""}
                    disabled={!!source}
                    onChange={(e) => updateLink({ applicationId: e.target.value || null })}
                  >
                    <option value="">独立学习</option>
                    {workspace.state.applications.map((a) => (
                      <option key={a.id} value={a.id}>
                        {applicationName(a.id)}
                      </option>
                    ))}
                  </select>
                </Field>
                {link.applicationId && (
                  <Field label="真实面试轮次">
                    <select
                      value={link.interviewId || ""}
                      onChange={(e) => updateLink({ ...link, interviewId: e.target.value || null })}
                    >
                      <option value="">无</option>
                      {workspace.state.interviews
                        .filter((i) => i.applicationId === link.applicationId)
                        .map((i) => (
                          <option key={i.id} value={i.id}>
                            {i.title}
                          </option>
                        ))}
                    </select>
                  </Field>
                )}
                <Field label="练习或模拟场次">
                  <select
                    value={link.sessionId || ""}
                    disabled={!!source}
                    onChange={(e) => updateLink({ ...link, sessionId: e.target.value || null })}
                  >
                    <option value="">无</option>
                    {catalog.sessions
                      .filter((s) => !link.applicationId || s.applicationId === link.applicationId)
                      .map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.role} · {formatDate(s.createdAt)}
                        </option>
                      ))}
                  </select>
                </Field>
              </fieldset>
              <div className="knowledge-actions">
                <button disabled={busy || sourceState !== "ready"} onClick={() => void write("mark_studied")}>
                  记为已学习
                </button>
              </div>
              <Field
                label="个人笔记"
                hint={
                  !draft && anchoredNote && anchoredNote.id !== latest?.id
                    ? "编辑框显示最新笔记。也可从上方历史笔记另存新版。"
                    : undefined
                }
              >
                <textarea
                  rows={5}
                  disabled={busy || sourceState !== "ready"}
                  value={body}
                  onChange={(e) => {
                    const next = e.target.value;
                    setDrafts((all) => ({
                      ...all,
                      [draftKey]: { ...(all[draftKey] ?? newDraft()), body: next },
                    }));
                  }}
                />
              </Field>
              {stale && (
                <div role="alert">
                  另一个编辑已保存了新版，请在下方历史中核对。
                  <button
                    onClick={() =>
                      setDrafts((all) => ({ ...all, [draftKey]: { ...draft, base: latest?.id ?? null } }))
                    }
                  >
                    已核对，保留我的草稿
                  </button>
                </div>
              )}
              <div className="knowledge-actions">
                <button
                  disabled={busy || stale || !draft || !body.trim() || sourceState !== "ready"}
                  onClick={() => void write("save_note")}
                >
                  保存笔记
                </button>
                {draft && (
                  <button disabled={busy} onClick={() => removeDraft(draftKey)}>
                    放弃草稿
                  </button>
                )}
              </div>
              <h3>笔记历史（{current.notes.length}）</h3>
              {current.notes.map((n) => (
                <details key={n.id} className="knowledge-history">
                  <summary>
                    {formatDate(n.savedAt)} · {n.id === latest?.id ? "最新笔记" : "历史笔记"} · 题版{" "}
                    {n.questionVersionId.slice(-8)}
                  </summary>
                  <p className="knowledge-verbatim">{n.body}</p>
                  <small>{linkLabel(n.link)}</small>
                  <div className="knowledge-actions">
                    <button
                      onClick={() => {
                        setContext({
                          ...n.origin,
                          questionVersionId: n.questionVersionId,
                          noteVersionId: n.id,
                        });
                        go(n.questionVersionId);
                      }}
                    >
                      当时题版与笔记
                    </button>
                    {sourceLink(n.origin)}
                    <button
                      onClick={() =>
                        onPractice(
                          { ...n.origin, questionVersionId: n.questionVersionId, noteVersionId: n.id },
                          n.link.applicationId,
                        )
                      }
                    >
                      据此笔记复练
                    </button>
                  </div>
                </details>
              ))}
              <h3>学习记录（{current.records.length}）</h3>
              {current.records.map((r) => (
                <div key={r.id} className="knowledge-history">
                  <strong>{r.activity === "practice" ? "开始复练" : "已学习"}</strong> ·{" "}
                  {formatDate(r.savedAt)}
                  <div className="knowledge-actions">
                    <button onClick={() => go(r.questionVersionId)}>当时题版</button>
                    {sourceLink(r.origin)}
                    {r.link.sessionId && (
                      <button onClick={() => onOpenSession(r.link.sessionId!)}>
                        {r.activity === "practice" ? "打开复练场次" : "关联场次"}
                      </button>
                    )}
                    {r.origin.noteVersionId && (
                      <button
                        onClick={() => {
                          setContext(r.origin);
                          go(r.questionVersionId);
                        }}
                      >
                        当时笔记
                      </button>
                    )}
                  </div>
                  {linkLabel(r.link) && <small>{linkLabel(r.link)}</small>}
                </div>
              ))}
            </>
          )}
        </article>
      </div>
    </div>
  );
}
