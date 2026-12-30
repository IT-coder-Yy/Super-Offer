import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import takeoff from "../assets/takeoff.webp";
import { StampFrame, stampViewBox } from "./Postmark";
import "./startup.css";

const duration = 3000;
const landingAt = 2270;
// Linux 宿主返回实际加载结果，其他平台沿用 MP4。
const webm = "__SUPER_OFFER_WEBM__" in window ? window.__SUPER_OFFER_WEBM__ : undefined;

async function playIntro(video: HTMLVideoElement) {
  // WebKitGTK 不能直接播放 tauri:// 地址，将随包的无声 WebM 交给内存播放器。
  if (webm) {
    const response = await fetch("/assets/arrival.webm");
    if (!response.ok) throw Error("无法读取开场视频");
    const bytes = await response.arrayBuffer();
    if (!video.isConnected) return;
    const source = new MediaSource();
    const opened = new Promise(resolve => { source.onsourceopen = resolve; });
    video.srcObject = source;
    await opened;
    if (!video.isConnected) return;
    const buffer = source.addSourceBuffer('video/webm; codecs="vp8"');
    buffer.onupdateend = () => { if (source.readyState === "open") source.endOfStream(); };
    buffer.appendBuffer(bytes);
  }
  await video.play();
}

function smooth(t: number) {
  const v = Math.max(0, Math.min(1, t));
  return v * v * (3 - 2 * v);
}

function consume(event: KeyboardEvent) {
  event.preventDefault();
  event.stopPropagation();
}

// 失焦或按下独立按键后只拦截原键的长按。即使漏掉松键，重按也会清除旧记录。
function waitForRelease(firstKey: string) {
  const held = new Set([firstKey]);
  let repeatOnly = false;
  const controller = new AbortController();
  const { signal } = controller;
  const release = () => controller.abort();
  const onKey = (event: KeyboardEvent) => {
    const key = event.code || event.key;
    if (event.type === "keyup" || !event.repeat) held.delete(key);
    if (!held.size) return release();
    if (event.type === "keyup") return;

    const combo = !repeatOnly && ["Control", "Shift", "Alt", "Meta"].some(
      mod => event.key !== mod && event.getModifierState(mod) &&
        (held.has(mod) || held.has(mod + "Left") || held.has(mod + "Right")),
    );
    if (held.has(key) || combo) {
      held.add(key);
      consume(event);
    } else {
      repeatOnly = true;
    }
  };
  window.addEventListener("keydown", onKey, { capture: true, signal });
  window.addEventListener("keyup", onKey, { capture: true, signal });
  window.addEventListener("blur", () => { repeatOnly = true; }, { signal });
  return release;
}

// 按当前窗口里邮票的真实位置收尾，空看板和有投递记录的信纸布局不同。
function land(card: HTMLElement, content: HTMLElement) {
  const art = content.querySelector<SVGImageElement>(".postal-art");
  const paper = art?.closest(".postal");
  const ink = paper?.querySelector(".postal-ink");
  const matrix = art?.getScreenCTM();
  if (!art || !paper || !ink || !matrix || !art.getClientRects().length) {
    return [card.animate({ opacity: [1, 0] }, { duration: 360, fill: "forwards" })];
  }

  const box = art.getBBox();
  const center = new DOMPoint(box.x + box.width / 2, box.y + box.height / 2).matrixTransform(matrix);
  const { clientWidth: width, clientHeight: height } = card;
  const angle = Math.atan2(matrix.b, matrix.a);
  const scale = (box.height * Math.hypot(matrix.a, matrix.b)) / height;
  const frames = Array.from({ length: 37 }, (_, i) => {
    const t = i / 36;
    const drop = smooth(t);
    const trim = smooth(t * 1.8);
    const x = (center.x - width / 2) * smooth((t - 0.05) / 0.92);
    const y = (center.y - height / 2) * smooth((t - 0.16) / 0.84);
    const turn = angle * drop - 0.16 * Math.sin(Math.PI * drop);
    return {
      width: width + (height * box.width / box.height - width) * trim + "px",
      transform: `translate(-50%, -50%) translate(${x}px, ${y}px) rotate(${turn}rad) scale(${scale ** drop})`,
    };
  });

  return [
    card.animate(frames, { duration: 590, fill: "forwards" }),
    card.animate({ opacity: [1, 0] }, { delay: 560, duration: 40, fill: "forwards" }),
    paper.animate({ opacity: [0, 1] }, { delay: 540, duration: 30, fill: "backwards" }),
    ink.animate(
      [
        { opacity: 0, transform: "scale(1.4)" },
        { opacity: 0.79, transform: "scale(.93)" },
        { opacity: 0.79, transform: "scale(1)" },
      ],
      { delay: 555, duration: 145, fill: "backwards" },
    ),
  ];
}

export function StartupIntro({ children }: { children: ReactNode }) {
  const [active, setActive] = useState(() => webm !== false && !new URLSearchParams(location.search).has("activation"));
  const [motion] = useState(() => matchMedia("(prefers-reduced-motion: reduce)"));
  const overlay = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const card = useRef<HTMLDivElement>(null);
  const skipKey = useRef("");

  useLayoutEffect(() => {
    if (!active) {
      if (skipKey.current && document.hasFocus()) {
        content.current?.querySelector<HTMLButtonElement>(".brand")?.focus({ preventScroll: true });
        return waitForRelease(skipKey.current);
      }
      return;
    }
    const intro = overlay.current!;
    const video = intro.querySelector("video");
    const finish = () => setActive(false);
    const skip = (event: KeyboardEvent) => {
      consume(event);
      if (intro.contains(document.activeElement)) skipKey.current = event.code || event.key;
      finish();
    };
    const onVisibility = () => { if (document.hidden) finish(); };
    intro.focus({ preventScroll: true });
    window.addEventListener("keydown", skip, true);
    document.addEventListener("visibilitychange", onVisibility);
    motion.addEventListener("change", finish);
    // 本地媒体解码慢或失败时也不能一直挡住工作区。
    const timeout = window.setTimeout(finish, motion.matches ? 300 : duration);
    let landing: number | undefined;
    let animations: Animation[] = [];
    const positionStamp = () => {
      // 调窗后先撤销旧尺寸，再按原起点续播，避免重新计时。
      const start = animations[0]?.startTime;
      animations.forEach(animation => animation.cancel());
      animations = land(card.current!, content.current!);
      if (start != null) for (const animation of animations) animation.startTime = start;
    };
    if (video) {
      void playIntro(video).catch(finish);
      landing = window.setTimeout(() => {
        intro.classList.add("landing");
        positionStamp();
        window.addEventListener("resize", positionStamp);
      }, landingAt);
    }
    return () => {
      window.clearTimeout(timeout);
      window.clearTimeout(landing);
      window.removeEventListener("resize", positionStamp);
      animations.forEach((animation) => animation.cancel());
      video?.pause();
      window.removeEventListener("keydown", skip, true);
      document.removeEventListener("visibilitychange", onVisibility);
      motion.removeEventListener("change", finish);
    };
  }, [active, motion]);

  return (
    <>
      <div ref={content} inert={active}>{children}</div>
      {active && (
        <div
          className="arrival"
          ref={overlay}
          role="dialog"
          aria-modal="true"
          aria-label="Super-Offer 开场动画，喜报到了"
          aria-describedby="arrival-hint"
          tabIndex={-1}
        >
          {motion.matches ? (
            <img src="/assets/icon.png" alt="" width="90" height="90" />
          ) : (
            <div className="arrival-card" ref={card} aria-hidden="true">
              <svg viewBox={stampViewBox} preserveAspectRatio="none">
                <StampFrame />
              </svg>
              <video src={webm ? undefined : "/assets/arrival.mp4"} poster={takeoff} muted playsInline disablePictureInPicture />
            </div>
          )}
          <button id="arrival-hint" onClick={() => setActive(false)}>按任意键跳过</button>
        </div>
      )}
    </>
  );
}
