import { useEffect, useRef, useState } from "react";
import { errorOf, request } from "./api";
import { Icon } from "./Icons";
import { bytesLabel, Dialog } from "./ui";
import type { Workspace } from "./types";

type Offer = { token: string; version: string; bytes: number; hot: boolean };

export function Updates({ info, busy }: { info: NonNullable<Workspace["update"]>; busy: boolean }) {
  const [offer, setOffer] = useState<Offer | null>(null);
  const [open, setOpen] = useState(false);
  const [ready, setReady] = useState(false);
  const [step, setStep] = useState("");
  const [error, setError] = useState("");
  const blocked = useRef(busy);
  blocked.current = busy;

  async function check() {
    setStep("正在检查更新…");
    setError("");
    try {
      setOffer(await request<Offer | null>("check_update"));
      setReady(false);
    } catch (e) {
      setError(errorOf(e).message);
    } finally {
      setStep("");
    }
  }
  useEffect(() => {
    if (info.enabled && !info.token) void check();
  }, [info.enabled, info.token]);

  async function apply() {
    if (!offer) return;
    setError("");
    const token = offer.token;
    try {
      if (!ready) {
        setStep("正在下载并核对签名…");
        await request("download_update", { token });
        setReady(true);
      }
      if (busy || blocked.current) return;
      setStep("正在备份并核对数据，请稍候…");
      await request("apply_update", { token, hasUnsavedEdits: blocked.current });
    } catch (e) {
      const error = errorOf(e);
      if (error.code === "UPDATE_UI") {
        setOffer(null);
        setReady(false);
        await check();
      }
      setError(error.message);
    } finally {
      setStep("");
    }
  }
  return (
    <>
      <button
        className="update-entry rail-icon"
        aria-label={offer ? "新版 " + offer.version : "软件更新"}
        onClick={() => {
          setOpen(true);
          if (info.enabled && !step && !offer) void check();
        }}
      >
        <Icon name="refresh" />
        <span>{offer ? "新版 " + offer.version : "软件更新"}</span>
        {offer && <i />}
      </button>
      {open && (
        <Dialog
          title="软件更新"
          busy={!!step}
          onCancel={() => setOpen(false)}
          actions={
            <>
              <button className="secondary" disabled={!!step} onClick={() => setOpen(false)}>
                关闭
              </button>
              {offer && (
                <button className="primary" disabled={!!step || (ready && busy)} onClick={() => void apply()}>
                  {ready ? "应用更新" : busy ? "先下载" : "下载并更新"}
                </button>
              )}
            </>
          }
        >
          <p>
            当前界面 {info.version} · 客户端 {info.native}
          </p>
          {info.message && <p>{info.message}</p>}
          {offer ? (
            <>
              <h3>
                {offer.hot ? "界面更新" : "完整升级"} · {offer.version}
              </h3>
              <p>
                {bytesLabel(offer.bytes)}。
                {offer.hot ? "更新后会刷新窗口。" : "还会下载当前版本的恢复安装包。安装完毕后自动重启。"}
              </p>
              <p>应用前会备份已保存的数据、简历、音频和项目副本。备份或验签失败时保留当前版本。</p>
              {busy && (
                <p className="notice">
                  {ready ? "下载已完成。" : ""}请先完成任务、保存或放弃草稿，再回来应用更新。
                </p>
              )}
            </>
          ) : (
            !step &&
            !error && <p>{info.enabled ? "当前已是最新版本。" : "本地构建未配置发行公钥，更新已关闭。"}</p>
          )}
          {step && <p role="status">{step}</p>}
          {error && (
            <p className="notice error" role="alert">
              {error}
            </p>
          )}
        </Dialog>
      )}
    </>
  );
}

export function Recovery() {
  const [path, setPath] = useState("");
  const [useBackup, setUseBackup] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    void request<string | null>("recovery_path")
      .then((p) => setPath(p ?? ""))
      .catch(() => {});
  }, []);
  if (!path) return null;
  return (
    <div>
      <p>确认后会离线核对安装包、工作区和附件，再安装上一版本。请勿直接运行缓存安装包。</p>
      <p>{path}</p>
      <button
        className="primary"
        disabled={busy}
        onClick={async () => {
          setBusy(true);
          try {
            await request("recover_program", { confirmed: true, useBackup });
          } catch (e) {
            const error = errorOf(e);
            setUseBackup(error.code === "UPDATE_USE_BACKUP");
            setError(error.message);
            setBusy(false);
          }
        }}
      >
        {useBackup ? "从升级前备份恢复到新目录" : "恢复上一版本和数据"}
      </button>
      {error && <p role="alert">{error}</p>}
    </div>
  );
}
