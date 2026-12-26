// 由 engine 将此函数和 installWorld 一同放入所选文档的隔离世界。
// 只接收显示状态及当前文档的字段引用，不持有档案内容。
export function createOverlay(host, shadow, documentId, send, elements, layout) {
  let view = { profiles: [], status: "ready" };
  let lastTick = Date.now(),
    pendingProfile = null,
    profileSequence = 0,
    profilesKey = "";
  let collapsed = layout.collapsed,
    right = layout.right,
    top = layout.top;
  let lastPending = null;

  const make = (tag, cls, text) => {
    const el = document.createElement(tag);
    if (cls) el.className = cls;
    if (text) el.textContent = text;
    if (tag === "button") el.type = "button";
    return el;
  };
  const logo = () => {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("viewBox", "0 0 36 36");
    svg.setAttribute("aria-hidden", "true");
    const path = document.createElementNS(svg.namespaceURI, "path");
    path.setAttribute("fill", "currentColor");
    path.setAttribute(
      "d",
      "M14.4 2.9H35L28.8 11H14.7a2 2 0 0 0-1.6.8L7 19.7l-2.6-2.1a4.7 4.7 0 0 1-.8-6.5l4.2-5.4a8.5 8.5 0 0 1 6.6-2.8ZM21.6 33.1H1L7.2 25h14.1c.7 0 1.2-.3 1.6-.8l6.1-7.9 2.6 2.1a4.7 4.7 0 0 1 .8 6.5l-4.2 5.4a8.5 8.5 0 0 1-6.6 2.8ZM15.2 13.4h12.7l-7.1 9.2H8.1z",
    );
    svg.append(path);
    return svg;
  };

  const style = make("style");
  style.textContent = `
    *{box-sizing:border-box}
    [hidden]{display:none!important}
    section,.launcher{color-scheme:light;font:13px/1.5 SuperOfferYozai,system-ui,sans-serif;color:#302821;letter-spacing:normal;direction:ltr}
    section{width:min(284px,calc(100vw - 24px));max-height:calc(100dvh - 24px);overflow:auto;overscroll-behavior:contain;
      background:#fffcf5;border:1px solid #d9cfbd;border-radius:13px;box-shadow:0 12px 44px #36271725,0 2px 6px #36271708;scrollbar-width:thin;scrollbar-color:#d9cfbd transparent}
    header,footer,.site,.summary,.counts,.actions{display:flex;align-items:center;gap:8px}
    header{position:sticky;top:0;z-index:1;padding:10px 12px 10px 16px;background:linear-gradient(105deg,#fce9d8,#fffcf5);border-bottom:1px solid #e4ddd0;cursor:grab;touch-action:none;user-select:none}
    header:active,.launcher:active{cursor:grabbing}
    header svg{width:23px;color:#be4524}
    header strong{font-size:17px;flex:1;line-height:1.25}
    .grip{width:10px;height:15px;background:radial-gradient(circle,#9e9180 1px,transparent 1.3px) 0 0/5px 5px}
    .body{padding:14px 17px 12px}
    .site{color:#786e62;font-size:12px;margin-bottom:10px}
    .site:before{content:"";display:block;width:7px;height:7px;flex:none;border-radius:50%;background:#499565;box-shadow:0 0 0 3px #4995651c;margin:0 2px}
    .site.off:before{background:#b18a55}
    .site span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
    label,small,.counts,.actions{color:#61574e;font-size:12px}
    button,select,option{font:inherit;color:inherit}
    button,select{border:1px solid #d9cfbd;background:#fffcf5;border-radius:6px;padding:7px 9px;min-height:36px;scroll-margin-top:55px;scroll-margin-bottom:6px}
    select{display:block;font-size:13px;margin:4px 0 15px;width:100%}
    button{cursor:pointer;white-space:nowrap}
    button:hover:enabled{background:#f5eee1;color:#a9381c}
    button:disabled{cursor:default;opacity:.5}
    button:focus-visible,select:focus-visible{outline:2px solid #d57859;outline-offset:2px}
    .collapse,.counts button,.actions button,footer button{border:0;background:transparent;padding:2px 4px;min-height:26px}
    .collapse{font-size:18px;width:28px;line-height:1}
    .summary,.counts,footer{justify-content:space-between}
    .summary span,footer small{font-size:11px;color:#786e62}
    .track{height:5px;margin:7px 0 4px;background:#e4ddd0;border-radius:6px;overflow:hidden}
    .track i{display:block;height:100%;background:#be4524;border-radius:6px}
    .counts{gap:12px;margin-bottom:10px;flex-wrap:wrap}
    .counts button{margin-left:auto;color:#be4524;padding-right:0}
    .counts button:enabled:after{content:" ›"}
    .main{display:grid;grid-template-columns:1fr 1fr;gap:8px}
    .main button{min-height:38px;padding-inline:4px}
    .main .fill{background:#be4524;color:#fffcf5;border-color:#be4524;font-weight:700}
    .main .fill:hover:enabled{color:white;background:#a9381c}
    .choices{display:flex;gap:5px;flex-wrap:wrap;margin:8px 0 14px;font-size:12px}
    .choices button{flex:auto;min-height:32px;padding:4px}
    .actions{margin-top:9px;justify-content:flex-end}
    .actions .stop{color:#a9381c}
    p{margin:9px 0 0;overflow-wrap:anywhere;color:#786e62;font-size:12px}
    footer{border-top:1px solid #ece6d9;padding:8px 16px 8px 12px;font-size:12px;color:#61574e}
    .launcher{position:relative;display:grid;place-items:center;touch-action:none;user-select:none;width:54px;height:54px;padding:0;
      background:#be4524;color:#fffaf2;border:3px solid #fffcf5;border-radius:50%;box-shadow:0 6px 24px #4e291d3d,0 1px 4px #47251622}
    .launcher svg{width:29px;pointer-events:none}
    .launcher:hover:enabled{color:white;background:#a9381c}
    .badge{position:absolute;right:-5px;top:-5px;border-radius:12px;border:2px solid #fffcf5;background:#302821;
      color:#fffaf2;font:bold 11px/17px SuperOfferYozai,system-ui,sans-serif;min-width:21px;padding:0 3px;pointer-events:none}
    @media(max-height:320px){header{position:static}button,select{scroll-margin:3px}}
  `;
  const box = make("section");
  box.id = "super-offer-panel";
  box.setAttribute("aria-label", "Super-Offer 填写面板");
  const launcher = make("button", "launcher");
  launcher.title = "打开填写面板 · 拖动可移动";
  launcher.setAttribute("aria-label", "打开填写面板");
  launcher.setAttribute("aria-controls", box.id);
  const badge = make("span", "badge");
  launcher.append(logo(), badge);
  const header = make("header");
  header.title = "拖动可移动填写面板";
  const collapse = make("button", "collapse", "−");
  collapse.setAttribute("aria-label", "收起面板");
  collapse.title = "收起面板 (Esc)";
  header.append(logo(), make("strong", "", "Super-Offer"), make("i", "grip"), collapse);
  const body = make("div", "body");
  const site = make("div", "site");
  site.append(make("span", "", location.hostname));
  const profile = make("select");
  profile.setAttribute("aria-label", "填写档案");
  const profileLabel = make("label", "", "填写档案");
  profileLabel.append(profile);
  const conflict = make("div"), question = make("p"), choices = make("div", "choices");
  conflict.hidden = true;
  conflict.append(question, choices);
  const summary = make("div", "summary"),
    state = make("strong"),
    total = make("span");
  summary.append(state, total);
  const track = make("div", "track"),
    progress = make("i");
  track.append(progress);
  const counts = make("div", "counts"),
    filled = make("span"),
    kept = make("span"),
    pending = make("button");
  counts.append(filled, kept, pending);
  const status = make("p");
  status.setAttribute("aria-live", "polite");
  const primary = make("div", "main"),
    actions = make("div", "actions"),
    footer = make("footer");
  const buttons = new Map([
    ["profile", profile],
    ["collapse", collapse],
    ["open", launcher],
    ["pending", pending],
    ["handle", header],
  ]);
  for (const [choice, label] of [["bound", "使用申请档案"], ["selected", "使用所选档案"], ["cancel", "取消"]]) {
    const button = make("button", "", label);
    button.addEventListener("click", (e) => {
      if (e.isTrusted && pendingProfile && !conflict.hidden)
        send("profile-choice", { requestId: pendingProfile.requestId, choice });
    });
    buttons.set(choice, button);
    choices.append(button);
  }
  for (const [command, label] of Object.entries({
    fill: "一键填写",
    blank: "补充填写",
    pause: "暂停",
    resume: "继续",
    stop: "停止",
    return: "返回客户端",
  })) {
    const button = make("button", command, label);
    button.addEventListener("click", (e) => {
      if (e.isTrusted && !button.disabled) send(command, { profileVersionId: view.profileVersionId });
    });
    buttons.set(command, button);
    (command === "return" ? footer : command === "fill" || command === "blank" ? primary : actions).append(
      button,
    );
  }
  buttons.get("fill").title = "填写可识别字段，保留你已手动修改的内容";
  buttons.get("blank").title = "只补充空白字段，不覆盖已有内容";
  footer.append(make("small", "", "由你最终提交"));
  body.append(site, profileLabel, conflict, summary, track, counts, primary, actions, status);
  box.append(header, body, footer);
  if (typeof CSSStyleSheet.prototype.replaceSync === "function" && "adoptedStyleSheets" in shadow) {
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(style.textContent);
    shadow.adoptedStyleSheets = [sheet];
  } else shadow.append(style);
  shadow.append(launcher, box);

  function position() {
    const rect = host.getBoundingClientRect();
    const width = Math.min(innerWidth, document.documentElement.clientWidth || innerWidth);
    const height = Math.min(innerHeight, document.documentElement.clientHeight || innerHeight);
    right = Math.max(12, Math.min(right, width - rect.width - 12));
    top = Math.max(12, Math.min(top, height - rect.height - 12));
    host.style.setProperty("right", right + "px", "important");
    host.style.setProperty("top", top + "px", "important");
  }
  function remember() {
    send("layout", { collapsed, right: Math.round(right), top: Math.round(top) });
  }
  function show(compact, user = true) {
    collapsed = compact;
    box.hidden = compact;
    launcher.hidden = !compact;
    launcher.setAttribute("aria-expanded", String(!compact));
    position();
    if (user) {
      (compact ? launcher : collapse).focus({ preventScroll: true });
      remember();
    }
  }
  show(collapsed, false);
  let moved = false;
  for (const grip of [header, launcher]) {
    let drag = null;
    grip.addEventListener("pointerdown", (e) => {
      if (!e.isTrusted || !e.isPrimary || e.button !== 0 || e.target === collapse) return;
      moved = false;
      drag = { pointer: e.pointerId, x: e.clientX, y: e.clientY, right, top };
      grip.setPointerCapture(e.pointerId);
    });
    grip.addEventListener("pointermove", (e) => {
      if (!e.isTrusted || drag?.pointer !== e.pointerId) return;
      const dx = e.clientX - drag.x,
        dy = e.clientY - drag.y;
      if (!moved && Math.hypot(dx, dy) < 5) return;
      moved = true;
      right = drag.right - dx;
      top = drag.top + dy;
      position();
    });
    grip.addEventListener("lostpointercapture", (e) => {
      if (!e.isTrusted || drag?.pointer !== e.pointerId) return;
      drag = null;
      if (moved) remember();
    });
  }
  launcher.addEventListener("click", (e) => {
    if (e.isTrusted && (!moved || !e.detail)) show(false);
  });
  collapse.addEventListener("click", (e) => {
    if (e.isTrusted) show(true);
  });
  shadow.addEventListener("keydown", (e) => {
    if (e.isTrusted && e.key === "Escape" && !box.hidden) {
      e.preventDefault();
      e.stopPropagation();
      show(true);
    }
  });
  const resize = new ResizeObserver(position);
  resize.observe(host);
  window.addEventListener("resize", position);
  profile.addEventListener("change", (e) => {
    if (!e.isTrusted || profile.value === view.profileVersionId) return;
    pendingProfile = { requestId: `${documentId}:${++profileSequence}`, versionId: profile.value };
    render();
    send("profile", { profileVersionId: profile.value, requestId: pendingProfile.requestId });
  });
  profile.addEventListener("blur", () => render());
  pending.addEventListener("click", (e) => {
    if (!e.isTrusted || pending.disabled) return;
    const fields = view.pendingIds
      .map((id) => elements.get(id))
      .filter((el) => el?.isConnected && el.getClientRects().length);
    if (!fields.length) {
      send("return");
      return;
    }
    lastPending = fields[(fields.indexOf(lastPending) + 1) % fields.length];
    lastPending.scrollIntoView({ block: "center", inline: "nearest" });
    lastPending.focus({ preventScroll: true });
  });

  function render() {
    // 心跳不重建正在操作的原生下拉菜单。
    const key = JSON.stringify(view.profiles);
    if (key !== profilesKey && (shadow.activeElement !== profile || !profile.options.length)) {
      profile.replaceChildren(...view.profiles.map((p) => new Option(p.name, p.id)));
      profilesKey = key;
    }
    const selected = pendingProfile?.versionId || view.profileVersionId || "";
    if (profile.value !== selected && (pendingProfile || shadow.activeElement !== profile))
      profile.value = selected;
    const expired = Date.now() - lastTick > 6000;
    const connected = view.connected && !expired;
    const stopped = !connected || view.status === "stopped";
    const running = view.status === "running";
    profile.disabled = stopped || !!pendingProfile || view.profileSelection?.status === "pending";
    const bound = view.profileSelection?.conflict;
    conflict.hidden = stopped || !pendingProfile || !bound;
    if (!conflict.hidden) {
      const name = (id) => view.profiles.find((p) => p.id === id)?.name;
      question.textContent = `申请档案是「${name(bound)}」，所选档案是「${name(selected)}」。本次填写和附件使用哪一份？`;
    }
    site.classList.toggle("off", !connected);
    const labels = {
      ready: "等待填写",
      running: "正在填写",
      waiting: "请核对",
      paused: "已暂停",
      interrupted: "填写中断",
      stopped: "已停止",
    };
    state.textContent = !connected
      ? "连接已断开"
      : pendingProfile
        ? conflict.hidden ? "正在切换档案" : "请选择本次档案"
        : labels[view.status] || "等待填写";
    total.textContent = view.total ? `本页 ${view.total} 项` : "当前页面";
    progress.style.width =
      (view.total ? Math.min(100, ((view.filled + view.kept) * 100) / view.total) : 0) + "%";
    filled.textContent = "已填 " + (view.filled || 0);
    kept.textContent = "保留 " + (view.kept || 0);
    pending.textContent = "待处理 " + (view.pending || 0);
    pending.title = "定位下一项，无法定位时返回客户端核对";
    pending.disabled = stopped || running || !view.pending;
    badge.hidden = connected && !view.pending && !running;
    badge.textContent = !connected
      ? "!"
      : running
        ? "…"
        : view.pending > 99
          ? "99+"
          : String(view.pending || "");
    launcher.title = `${state.textContent} · ${pending.textContent} · 点击展开，拖动可移动`;
    const message = expired
      ? "连接已断开，请返回客户端重新连接"
      : pendingProfile
        ? conflict.hidden ? "确认切换后才能填写，可返回客户端核对。" : "选择或取消都不会改动网页。"
        : view.status === "ready"
          ? "补充填写只填空白，手动修改始终保留。"
          : view.message || "";
    if (status.textContent !== message) status.textContent = message;
    for (const name of ["fill", "blank", "resume"])
      buttons.get(name).disabled = stopped || !!pendingProfile || view.needsProfileConfirmation || running;
    buttons.get("pause").hidden = !running;
    buttons.get("pause").disabled = stopped;
    buttons.get("resume").hidden =
      !["paused", "waiting", "interrupted"].includes(view.status) || !!pendingProfile;
    buttons.get("stop").disabled = stopped;
    actions.hidden = stopped;
  }

  const lease = setInterval(() => {
    if (Date.now() - lastTick > 6000) render();
  }, 1000);
  return {
    reachable() {
      if (!host.isConnected) return false;
      position();
      const rect = (collapsed ? launcher : header).getBoundingClientRect();
      if (!rect.width || !rect.height) return false;
      return document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2) === host;
    },
    update(next) {
      view = next;
      lastTick = Date.now();
      if (
        pendingProfile &&
        next.profileSelection?.requestId === pendingProfile.requestId &&
        next.profileSelection.status !== "pending"
      )
        pendingProfile = null;
      render();
    },
    controlPoint(command) {
      const el = buttons.get(command);
      if (!el?.getClientRects().length) return null;
      el.scrollIntoView({ block: "nearest", inline: "nearest" });
      const r = el.getBoundingClientRect();
      return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
    },
    dispose() {
      clearInterval(lease);
      window.removeEventListener("resize", position);
      resize.disconnect();
    },
  };
}
