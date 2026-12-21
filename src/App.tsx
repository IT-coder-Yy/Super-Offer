import { useCallback, useEffect, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { errorOf, loadWorkspace, request } from "./api";
import { ApplicationsPanel } from "./ApplicationsPanel";
import { ProfilePanel } from "./ProfilePanel";
import { ModelPanel } from "./ModelPanel";
import { BackupPanel } from "./BackupPanel";
import { Recovery, Updates } from "./Updates";
import { BrowserPanel } from "./BrowserPanel";
import { ProjectsPanel } from "./ProjectsPanel";
import { InterviewPanel } from "./InterviewPanel";
import { KnowledgePanel } from "./KnowledgePanel";
import { AudioReviewPanel } from "./AudioReviewPanel";
import type { InterviewTarget, PracticeOrigin } from "./s4-types";
import { Dialog } from "./ui";
import { Icon } from "./Icons";
import { RailIcon, type RailIconName } from "./RailIcon";
import type { ProfileData, Workspace } from "./types";

const navigation = [
  { id: "applications", name: "投递看板", icon: "grid" },
  { id: "profiles", name: "个人档案", icon: "id" },
  { id: "browser", name: "浏览器填写", icon: "web" },
  { id: "projects", name: "项目材料", icon: "folder" },
  { id: "interview", name: "文字面试", icon: "chat" },
  { id: "knowledge", name: "题库与笔记", icon: "book" },
  { id: "audio", name: "转写与复盘", icon: "wave" },
  { id: "models", name: "AI 服务", icon: "sparkle" },
  { id: "backup", name: "数据备份", icon: "db" },
] satisfies { id: string; name: string; icon: RailIconName }[];

export function App() {
  const [workspace, setWorkspace] = useState<Workspace | null>(null);
  const [failure, setFailure] = useState("");
  const [tab, setTab] = useState("applications");
  const [visited, setVisited] = useState<Set<string>>(new Set());
  function navigate(id: string) {
    if (tab !== id) {
      setNotice(null);
      window.scrollTo({ top: 0 });
    }
    setTab(id);
    setVisited((tabs) => (tabs.has(id) ? tabs : new Set([...tabs, id])));
  }
  const [notice, setNotice] = useState<{
    message: string;
    error: boolean;
  } | null>(null);
  const [profileDirty, setProfileDirty] = useState(false);
  const [applicationDirty, setApplicationDirty] = useState(false);
  const [modelDirty, setModelDirty] = useState(false);
  const [browserDirty, setBrowserDirty] = useState(false);
  const [sourceDirty, setSourceDirty] = useState(false);
  const [interviewDirty, setInterviewDirty] = useState(false);
  const [knowledgeDirty, setKnowledgeDirty] = useState(false);
  const [audioDirty, setAudioDirty] = useState(false);
  const [knowledgeOrigin, setKnowledgeOrigin] = useState<PracticeOrigin | null>(
    null,
  );
  const [interviewTarget, setInterviewTarget] =
    useState<InterviewTarget | null>(null);
  function showInterview(target: InterviewTarget) {
    setInterviewTarget(target);
    navigate("interview");
  }
  function showKnowledge(origin: PracticeOrigin) {
    setKnowledgeOrigin({ ...origin });
    navigate("knowledge");
  }
  const [profileSelection, setProfileSelection] = useState<{
    versionId: string;
    data: ProfileData;
  } | null>(null);
  const [profileName, setProfileName] = useState("");
  const [closeOpen, setCloseOpen] = useState(false);
  const workspaceRef = useRef<Workspace | null>(null);
  const reloadQueue = useRef<Promise<void>>(Promise.resolve());
  const notify = useCallback(
    (message: string, error = false) => setNotice({ message, error }),
    [],
  );
  useEffect(() => {
    if (!notice || notice.error) return;
    const timer = window.setTimeout(() => setNotice(null), 3600);
    return () => window.clearTimeout(timer);
  }, [notice]);
  const reload = useCallback(() => {
    const nextLoad = reloadQueue.current.then(async () => {
      const next = await loadWorkspace();
      if (
        workspaceRef.current &&
        workspaceRef.current.state.datasetId !== next.state.datasetId
      ) {
        setProfileDirty(false);
        setApplicationDirty(false);
        setModelDirty(false);
        setBrowserDirty(false);
        setSourceDirty(false);
        setInterviewDirty(false);
        setKnowledgeDirty(false);
        setAudioDirty(false);
        setInterviewTarget(null);
        setKnowledgeOrigin(null);
        setProfileSelection(null);
      }
      workspaceRef.current = next;
      setWorkspace(next);
      setFailure("");
      return next;
    });
    reloadQueue.current = nextLoad.then(
      () => {},
      () => {},
    );
    return nextLoad;
  }, []);
  useEffect(() => {
    void reload().catch((e) => setFailure(errorOf(e).message));
  }, [reload]);
  // 只在新窗口内容已挂载且成功读到工作区后确认本次切换。
  const update = workspace?.update;
  useEffect(() => {
    if (
      !update?.token ||
      (update.switchingUi &&
        new URLSearchParams(location.search).get("activation") !== update.token)
    )
      return;
    void request("update_ready", {
      token: update.token,
      version: import.meta.env.VITE_SUPER_OFFER_VERSION,
    })
      .then(reload)
      .catch((e) => setFailure(errorOf(e).message));
  }, [update?.token, reload]);
  const hasUnsavedEdits =
    profileDirty ||
    applicationDirty ||
    modelDirty ||
    browserDirty ||
    sourceDirty ||
    interviewDirty ||
    knowledgeDirty ||
    audioDirty;
  const guarded = useRef(false);
  guarded.current =
    hasUnsavedEdits ||
    (!!workspace && Object.values(workspace.activity).some(Boolean)) ||
    !!workspace?.state.tasks.some((t) => t.status === "running");
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let disposed = false;
    let retryDelay = 0;
    const schedule = () => {
      if (disposed || timer) return;
      timer = setTimeout(async () => {
        timer = undefined;
        try {
          await reload();
          retryDelay = 0;
        } catch (e) {
          if (disposed) return;
          const error = errorOf(e);
          if (!retryDelay || error.code !== "WRITE_FAILED")
            notify(error.message, true);
          if (error.code === "WRITE_FAILED") {
            retryDelay = Math.min(4000, Math.max(500, retryDelay * 2));
            schedule();
          } else retryDelay = 0;
        }
      }, retryDelay || 120);
    };
    const subscriptions = [
      listen("state-changed", schedule),
      listen("model-task-updated", schedule),
      listen("request-close", () => {
        if (guarded.current) setCloseOpen(true);
        else
          void request("exit", { confirmed: true }).catch((e) =>
            notify(errorOf(e).message, true),
          );
      }),
    ];
    for (const subscription of subscriptions)
      void subscription
        .then((unlisten) => {
          if (disposed) unlisten();
        })
        .catch(() => {});
    return () => {
      disposed = true;
      if (timer) clearTimeout(timer);
      for (const subscription of subscriptions)
        void subscription.then((unlisten) => unlisten()).catch(() => {});
    };
  }, [reload, notify]);
  const current = navigation.find((item) => item.id === tab)!;
  const drafts: Record<string, boolean> = {
    profiles: profileDirty,
    applications: applicationDirty,
    models: modelDirty,
    browser: browserDirty,
    projects: sourceDirty,
    interview: interviewDirty,
    knowledge: knowledgeDirty,
    audio: audioDirty,
  };
  return (
    <div className="app-shell">
      <aside className="mail-rail">
        <button
          className="brand"
          title="Super-Offer 首页"
          onClick={() => navigate("applications")}
        >
          <img src="/assets/icon.png" width="35" height="35" alt="" draggable={false} />
        </button>
        <nav aria-label="主导航">
          {navigation.map((item) => (
            <button
              key={item.id}
              className={`rail-icon ${tab === item.id ? "chosen" : ""}`}
              aria-label={item.name}
              aria-current={tab === item.id ? "page" : undefined}
              onClick={() => navigate(item.id)}
            >
              <RailIcon name={item.icon} />
              <span>{item.name}</span>
              {drafts[item.id] && <i aria-label="有未保存编辑" />}
            </button>
          ))}
        </nav>
        <div className="rail-foot">
          {update && <Updates info={update} busy={guarded.current} />}
          <button
            className="rail-icon identity"
            aria-label="查看个人档案"
            onClick={() => navigate("profiles")}
          >
            {profileName ? Array.from(profileName)[0] : <Icon name="user" />}
            <span>{profileName || "我的档案"}</span>
          </button>
        </div>
      </aside>
      <main
        className={tab === "applications" ? "workspace-home" : "workspace-page"}
      >
        {notice && (
          <div
            className={`toast ${notice.error ? "error" : ""}`}
            role={notice.error ? "alert" : "status"}
          >
            <span>{notice.message}</span>
            <button
              className="icon-button"
              aria-label="关闭提示"
              onClick={() => setNotice(null)}
            >
              ×
            </button>
          </div>
        )}
        {failure ? (
          <div className="startup-error">
            <h2>无法打开本地工作区</h2>
            <p>{failure}</p>
            <Recovery />
            <button
              className="primary"
              onClick={() =>
                void request("exit", { confirmed: true }).catch((e) =>
                  setFailure(errorOf(e).message),
                )
              }
            >
              退出应用后重试
            </button>
          </div>
        ) : !workspace ? (
          <p className="loading" role="status">
            正在读取本地资料…
          </p>
        ) : (
          <div
            key={workspace.state.datasetId}
            className="pages"
            inert={!!update?.token}
          >
            {tab !== "applications" && (
              <header
                className={
                  tab === "profiles"
                    ? "page-header profile-back"
                    : "page-header"
                }
              >
                <button onClick={() => navigate("applications")}>
                  <Icon name="left" size={14} />
                  投递看板
                </button>
                {tab !== "profiles" && <h1>{current.name}</h1>}
              </header>
            )}
            <section className="home-section" hidden={tab !== "applications"}>
              <ApplicationsPanel
                workspace={workspace}
                reload={reload}
                notify={notify}
                onDirty={setApplicationDirty}
                visible={tab === "applications"}
                navigation={navigation}
                onNavigate={navigate}
                onPrepare={(applicationId) =>
                  showInterview({ kind: "application", applicationId })
                }
              />
            </section>
            <section hidden={tab !== "profiles"}>
              <ProfilePanel
                workspace={workspace}
                reload={reload}
                notify={notify}
                onDirty={setProfileDirty}
                onSelection={setProfileSelection}
                onIdentity={setProfileName}
              />
            </section>
            <section hidden={tab !== "models"}>
              <ModelPanel
                workspace={workspace}
                reload={reload}
                notify={notify}
                onDirty={setModelDirty}
              />
            </section>
            <section hidden={tab !== "browser"}>
              <BrowserPanel
                workspace={workspace}
                reload={reload}
                notify={notify}
                onDirty={setBrowserDirty}
                profileSelection={profileSelection}
                onProfiles={() => navigate("profiles")}
              />
            </section>
            <section hidden={tab !== "projects"}>
              <ProjectsPanel
                workspace={workspace}
                reload={reload}
                notify={notify}
                onDirty={setSourceDirty}
              />
            </section>
            <section hidden={tab !== "interview"}>
              <InterviewPanel
                workspace={workspace}
                reload={reload}
                notify={notify}
                onDirty={setInterviewDirty}
                visible={tab === "interview"}
                target={interviewTarget}
                onKnowledge={showKnowledge}
              />
            </section>
            <section hidden={tab !== "knowledge"}>
              {visited.has("knowledge") && (
                <KnowledgePanel
                  workspace={workspace}
                  reload={reload}
                  notify={notify}
                  onDirty={setKnowledgeDirty}
                  visible={tab === "knowledge"}
                  origin={knowledgeOrigin}
                  onPractice={(origin, applicationId) =>
                    showInterview({ kind: "practice", origin, applicationId })
                  }
                  onOpenReport={(reportId) =>
                    showInterview({ kind: "report", reportId })
                  }
                  onOpenSession={(sessionId) =>
                    showInterview({ kind: "session", sessionId })
                  }
                />
              )}
            </section>
            <section hidden={tab !== "audio"}>
              {visited.has("audio") && (
                <AudioReviewPanel
                  workspace={workspace}
                  reload={reload}
                  notify={notify}
                  onDirty={setAudioDirty}
                  visible={tab === "audio"}
                />
              )}
            </section>
            <section hidden={tab !== "backup"}>
              <BackupPanel
                visible={tab === "backup"}
                workspace={workspace}
                reload={reload}
                notify={notify}
                hasUnsavedEdits={hasUnsavedEdits}
              />
            </section>
          </div>
        )}
      </main>
      {closeOpen && (
        <Dialog
          title="退出前处理当前工作"
          onCancel={() => setCloseOpen(false)}
          actions={
            <>
              <button className="secondary" onClick={() => setCloseOpen(false)}>
                返回继续编辑
              </button>
              <button
                className="primary"
                onClick={() =>
                  void request("exit", { confirmed: true }).catch((e) =>
                    notify(errorOf(e).message, true),
                  )
                }
              >
                放弃未保存编辑并停止任务后退出
              </button>
            </>
          }
        >
          <p>
            未保存编辑会丢失。填写、项目导入和模型任务会停止，已经保存的回答与结果继续保留。
          </p>
        </Dialog>
      )}
    </div>
  );
}
