// 此函数只在选定页面的 CDP 隔离世界运行；页面主世界没有业务桥接权限。
export function installWorld(binding, documentId, otherPerson, font, createOverlay, layout, fieldIdentity) {
  globalThis.__superOffer?.dispose();
  const originalUrl = location.href;
  let mountedUrl = originalUrl;
  const elements = new Map(),
    ids = new WeakMap(),
    owned = new WeakMap(),
    touched = new WeakSet(),
    writes = new Map(),
    validationResults = new Map(),
    invalidFields = new Map(),
    uploadStates = new WeakMap(),
    forms = new Set(document.forms);
  let sequence = 0,
    view = { generation: "", status: "ready", profileName: "", profiles: [] },
    writing = false,
    lastTick = Date.now(),
    pendingNext = null;
  const host = document.createElement("aside");
  host.id = "super-offer-controls";
  host.style.cssText =
    "all:initial!important;display:block!important;position:fixed!important;right:12px!important;top:12px!important;z-index:2147483647!important;";
  const shadow = host.attachShadow({ mode: "closed" });
  // 字体从本机随面板载入，专用名称只供悬浮窗使用，避免覆盖网站字体。
  let panelFace;
  if (font) {
    try {
      const bytes = Uint8Array.fromBase64
        ? Uint8Array.fromBase64(font)
        : Uint8Array.from(atob(font), (c) => c.charCodeAt(0));
      panelFace = new FontFace("SuperOfferYozai", bytes, { sizeAdjust: "118%" });
      document.fonts.add(panelFace);
    } catch {
      // 字体不可用时仍须保留填写、停止和返回等操作。
    }
  }
  const send = (command, extra = {}) =>
    globalThis[binding](
      JSON.stringify({
        command,
        documentId,
        generation: view.generation,
        ...extra,
      }),
    );
  const overlay = createOverlay(host, shadow, documentId, send, elements, layout);
  const mount = () => {
    if (!host.isConnected && document.body) document.body.append(host);
  };
  const observer = new MutationObserver(mount);
  observer.observe(document.documentElement, {
    childList: true,
    subtree: true,
  });
  mount();
  const radios = (el) =>
    !el.name ? [el] : [...document.querySelectorAll("input[type=radio]")].filter(
      (x) => x.name === el.name && x.form === el.form,
    );
  const onInput = (event) => {
    if (event.isTrusted && !writing && event.target !== host) {
      pendingNext = null;
      if (["running", "waiting"].includes(view.status)) send("user-navigation");
      for (const el of event.target.type === "radio" ? radios(event.target) : [event.target]) {
        touched.add(el);
        const check = invalidFields.get(el);
        if (check?.requiresEdit) check.editedValue = String(value(el));
      }
    }
  };
  const onUserClick = (event) => {
    if (event.isTrusted && event.target !== host) {
      const picker = event.target.closest?.(".city-cascader");
      if (picker) touched.add(picker);
      const select = event.target.closest?.(".el-select")?.querySelector("input.el-input__inner");
      if (select) touched.add(select);
      pendingNext = null;
      if (["running", "waiting"].includes(view.status)) send("user-navigation");
    }
  };
  document.addEventListener("click", onUserClick, true);
  document.addEventListener("input", onInput, true);
  document.addEventListener("change", onInput, true);
  const normalize = (x) =>
    String(x ?? "")
      .replace(/[\s:：*＊]/g, "")
      .toLowerCase();
  const visible = (el) =>
    !!(
      el.getClientRects().length && getComputedStyle(el).visibility !== "hidden"
    );
  const labelText = (label) => {
    const copy = label.cloneNode(true);
    for (const child of copy.querySelectorAll(
      "input,select,textarea,[role=listbox],button,.ud-formily-item,.ud-formily-item-control,.ud__select__selector__selectItem,.el-form-item,.el-form-item__content",
    ))
      child.remove();
    return copy.textContent;
  };
  const itemSelector = ".ud-formily-item,.el-form-item";
  const formItem = (el) => {
    const item = el.closest(itemSelector);
    if (!item) return null;
    const element = item.classList.contains("el-form-item");
    const controls = item.querySelectorAll(element ? ":scope > .el-form-item__content" : ":scope > .ud-formily-item-control");
    const labels = item.querySelectorAll(element ? ":scope > .el-form-item__label" : ":scope > .ud-formily-item-label");
    return controls.length === 1 && controls[0].contains(el) && labels.length === 1
      ? { item, control: controls[0], labelElement: labels[0], label: labelText(labels[0]).trim() }
      : null;
  };
  const anotherEditor = (scope, el) => scope.isContentEditable ||
    [...scope.querySelectorAll("[contenteditable],[role=textbox],[role=spinbutton],[role=searchbox]")].some(node =>
      node !== el && visible(node) && (node.isContentEditable || node.matches("[role=textbox],[role=spinbutton],[role=searchbox]")));
  // 一些申请表用同一列表行的相邻列表示标题和输入区。只认一对一的普通字段。
  const listRow = (el) => {
    const row = el.closest("ul,ol");
    if (!row || ["radio", "checkbox"].includes(el.type)) return;
    const titles = row.querySelectorAll(":scope > li.text");
    const inputs = row.querySelectorAll(":scope > li.input");
    if (!titles.length || !inputs.length) return;
    if (titles.length !== 1 || !visible(titles[0]) || inputs.length !== 1 || !inputs[0].contains(el) ||
        anotherEditor(row, el) || el.matches("[role=combobox],[role=listbox]") ||
        [...row.querySelectorAll("input,textarea,select,[role=combobox],[role=listbox]")].some(
          node => node !== el && visible(node))) return { composite: true };
    return { title: titles[0] };
  };
  // 仅采信单个控件所属区域的说明。上传按钮可指明文件用途，普通操作按钮不描述字段。
  const inputHelp = (el, title, owner, upload) => {
    const scope = upload?.scope || title?.parentElement || owner?.control || el.closest(".form-group") || el.parentElement;
    let text = upload ? upload.actions.map(actionHint).join(" ") : "";
    if (!scope || scope.matches("form,body,html") ||
        (!title && scope.querySelectorAll("input:not([type=hidden]),textarea,select").length !== 1)) return text;
    const walker = document.createTreeWalker(scope, NodeFilter.SHOW_TEXT);
    for (let node; (node = walker.nextNode());) {
      const parent = node.parentElement;
      if (!node.data.trim() || title?.contains(parent) || !visible(parent) ||
          parent.closest("select,textarea,output,[role=listbox],.el-select-dropdown,button,[role=button],a") ||
          (upload && parent.closest("label[for]")?.control)) continue;
      text += " " + node.data.trim();
    }
    return text;
  };
  const required = (el) => {
    if (el.required || el.getAttribute("aria-required") === "true") return true;
    const star = listRow(el)?.title?.nextElementSibling;
    if (star?.matches(".redstar") && visible(star) && star.textContent.trim() === "*") return true;
    const owner = formItem(el);
    if (owner?.item.matches(".el-form-item.is-required")) return true;
    return !!owner && [...owner.labelElement.querySelectorAll(".ud-formily-item-asterisk")]
      .some((marker) => marker.closest(".ud-formily-item") === owner.item &&
        visible(marker) && marker.textContent.trim() === "*");
  };
  const atsxSelect = (el) => {
    const selector = el.closest(".atsx-select-selection[role=combobox]");
    return !!selector &&
      (el === selector || el.matches("input.atsx-select-search__field")) &&
      !!selector.querySelector("input.atsx-select-search__field");
  };
  // 只有同一单选框下明确归属的选项可用。异步搜索、多选和已移出控件的菜单交给用户。
  const elementOptions = (el) => {
    if (!el.readOnly || !el.matches(".el-select > .el-input > input.el-input__inner")) return null;
    const select = el.closest(".el-select");
    if (select.closest("button,a,[role=button]") || select.querySelector(".el-select__tags,.el-select-dropdown.is-multiple")) return null;
    const options = select.querySelectorAll(":scope > .el-select-dropdown .el-select-dropdown__list > li.el-select-dropdown__item");
    return options.length ? [...options] : null;
  };
  const citySelector = ".city-filter-in-form .city-cascader[aria-describedby]";
  const cityOption = async (el, wanted, originalProvince) => {
    const id = el.getAttribute("aria-describedby");
    if (!id || el.closest("button,a,[role=button]")) return null;
    const panels = document.querySelectorAll(`#${CSS.escape(id)}`);
    const panel = panels[0];
    if (panels.length !== 1 || !panel.matches(".nc-city-cascader-popover") || visible(panel)) return null;
    const items = (column) => {
      const menu = panel.querySelectorAll(".cascader-menu")[column];
      const itemType = column === 0 ? "div" : "label.el-radio";
      return [...(menu?.querySelectorAll(`:scope > .cascader-item:not(.city-input) > ${itemType}.cascader-item-content`) ?? [])]
        .filter((item) => item.textContent.trim() && !item.closest("button,a,[role=button],.is-disabled,[aria-disabled=true]") &&
          !item.querySelector("a,button,input:not([type=radio]),[role=button]") &&
          (!column || (item.control?.type === "radio" && item.contains(item.control) && !item.control.disabled)));
    };
    // 仅使用该控件自己的省市菜单。没有省份时只尝试网站列出的精确热门城市。
    const provinces = items(0);
    const parents = provinces.filter(item => wanted.startsWith(item.textContent.trim()) && wanted !== item.textContent.trim());
    const choices = parents.length ? parents : provinces.filter(item => item.textContent.trim() === "热门");
    if (choices.length !== 1) return null;
    const [parent] = choices, province = parent.textContent.trim();
    if (originalProvince && province !== originalProvince) return null;
    const prefix = province === "热门" ? "" : province;
    // 缓存重绘也会产生新节点。同名市必须用选项值确认归属，不能只拼接省名。
    const name = wanted.slice(prefix.length);
    const old = items(1), names = new Set(old.map(item => item.textContent.trim()));
    const active = () => provinces.find(p => p.parentElement?.classList.contains("cascader-item-select"));
    const before = active();
    const sameOrHot = before === parent || !prefix || before?.textContent.trim() === "热门";
    const reselect = originalProvince && old.some(item => item.control.checked && item.textContent.trim() === name);
    parent.click();
    const deadline = performance.now() + 1000;
    do {
      const column = items(1);
      const matches = column.filter(item => item.textContent.trim() === name);
      const [item] = matches;
      if (matches.length === 1 && parent.isConnected && panel.contains(parent) &&
          el.getAttribute("aria-describedby") === id && !visible(panel)) {
        // 热门列与省份列会复用节点和市名。两个不同省的同名市不能靠高亮判断。
        const selected = active();
        const confirmed = selected === parent && (before === parent ||
          column.some(option => !names.has(option.textContent.trim())));
        const radio = item.control, value = radio.value;
        const short = value === name && (!names.has(name) || reselect || (confirmed && sameOrHot));
        if ((!selected || selected === parent) && (confirmed || !old.includes(item)) &&
            ((prefix && value === wanted) || short)) {
          const checked = () => panel.isConnected && panel.contains(item) && el.getAttribute("aria-describedby") === id &&
            item.control === radio && radio.checked && radio.value === value && item.textContent.trim() === name;
          return { item, province, name, checked };
        }
      }
      await new Promise(resolve => setTimeout(resolve, 20));
    } while (performance.now() < deadline);
    return null;
  };
  const customSearch = (el) => el.matches(".ud__select__selector__search__input") ||
    atsxSelect(el) || (el.closest(".el-select") && !elementOptions(el));
  const disabled = (el) => !!el.disabled || (el.readOnly && !elementOptions(el)) ||
    !!el.closest(".el-select.is-disabled,.el-input.is-disabled,.city-cascader.is-disabled,[aria-disabled=true]");
  const unsupportedControl = (el) => {
    if (customSearch(el)) return "custom-select";
    if (listRow(el)?.composite) return "composite";
    const owner = formItem(el);
    if (owner && !["radio", "checkbox", "file"].includes(el.type)) {
      const inputs = [...owner.control.querySelectorAll("input,textarea")].filter((node) =>
        node.closest(itemSelector) === owner.item && visible(node) &&
        !customSearch(node) && !["hidden", "radio", "checkbox", "file", "button", "submit"].includes(node.type),
      );
      if (inputs.length > 1 || anotherEditor(owner.control, el)) return "composite";
    }
    if ([...(el.labels ?? [])].some(label => anotherEditor(label, el))) return "composite";
    return null;
  };
  const labels = (el) => [el.getAttribute("aria-label"), ...[...(el.labels ?? [])].map(labelText)].filter((s) => s?.trim());
  // 脚本可直接设置关联元素，此时对应的 ARIA 属性字符串为空。
  const references = (el, attribute) => {
    const nodes = attribute === "aria-controls" ? el.ariaControlsElements :
      attribute === "aria-describedby" ? el.ariaDescribedByElements : el.ariaLabelledByElements;
    return nodes ?? (el.getAttribute(attribute) || "").split(/\s+/).map(id => id && document.getElementById(id)).filter(Boolean);
  };
  const labelledBy = (el, attribute = "aria-labelledby") =>
    references(el, attribute).map(node => node.textContent).join(" ").trim();
  const descriptions = el => [el.title, el.getAttribute("aria-description"), labelledBy(el, "aria-describedby")];
  // 分开的中文提示可以连读，英文仍要保留词界。
  const hintText = text => text?.replace(/(?<=\p{Script=Han})\s+(?=\p{Script=Han})/gu, "");
  const identifiers = (el, hints = []) => [...hints, el.name, el.id, el.getAttribute("autocomplete")].join(" ")
    .replace(/[_\d]+|(?<=[a-z])(?=[A-Z]|(?:name|email|phone|tel)\b)/g, " ").trim();
  // 接收验证码的联系方式与输入验证码的控件分开判断。
  const verification = text => text?.replace(/(?:(?:手机(?:号码?)?|邮箱)[，,（(\s]*|用于|以)接收(?:短信|邮箱|邮件)?验证码/g, "")
    .match(/验证(?:代)?码|校验码|动态码|captcha|\b(?:otp|(?:verification|verify|sms|email|one[- ]?time)[- ]?code)\b/i)?.[0];
  const manual = text => verification(text) ||
    text?.match(/密码|同意|授权|承诺|声明|签字|签名|本人确认|人工确认|consent|password|declaration|authori[sz]ation|signature|\bagree(?:ment)?\b/i)?.[0];
  // 人工事项和身份冲突优先于普通标题。关联说明和属性只提取保护信号，不拿来猜字段。
  const protectedHint = (el, hints, group = "") => {
    const extra = identifiers(el, hints)
      .replace(/\bemergency(?:\s+contact)?\b/gi, "紧急联系人")
      .replace(/\b(?:advis[oe]r|mentor)\b/gi, "导师");
    const warning = hints.find(manual) || manual(extra);
    if (warning) return warning;
    const owner = hints.find(text => otherPerson.test(text));
    if (owner) {
      const role = owner.match(otherPerson)[0];
      // 只有各处身份一致时才能使用“导师姓名”等专有字段。
      const conflict = otherPerson.test(extra.replaceAll(role, ""));
      return !conflict && owner === hints.find(Boolean) && owner.length <= 200 ? owner : role;
    }
    const role = extra.match(otherPerson)?.[0];
    if (role && !(role.toLowerCase() === "family" && otherPerson.test(group))) return role;
  };
  const caption = (el, upload = el.type === "file" && uploadContext(el)) => {
    const names = labels(el), owner = formItem(el);
    const hints = [...names, labelledBy(el), owner?.label].map(hintText);
    const direct = names.join(" ").trim() || hints.find(Boolean);
    const pair = listRow(el);
    const row = hintText(pair?.title?.innerText.trim());
    const group = section(el);
    const ordinary = ["text", "tel", "email", "textarea", "select-one"].includes(el.type);
    const checkHints = row || ordinary || el.type === "file";
    const notes = [el.getAttribute("placeholder"), el.getAttribute("aria-placeholder"), ...descriptions(el),
      checkHints ? inputHelp(el, pair?.title, owner, upload) : ""].map(hintText);
    const text = protectedHint(el, [...hints, row, ...notes], group) || direct || (ordinary && row) || el.getAttribute("placeholder");
    return {
      label: text || el.getAttribute("name") || el.id || "未命名字段",
      section: group.slice(0, 200), hasCaption: !!text,
      requiresPersonalAction: !!(manual(text) || manual(group)),
      // 省市控件的 aria-describedby 指向会刷新的菜单，不是字段说明。
      hints: checkHints ? { list: !!row, texts: [...hints, ...notes,
        ...(otherPerson.test(text) ? [row, identifiers(el)] : [])].filter(Boolean) } : null,
    };
  };
  const label = el => caption(el).label;
  const key = (el) => {
    if (!ids.has(el)) {
      const id = `f${++sequence}`;
      ids.set(el, id);
      elements.set(id, el);
    }
    return ids.get(el);
  };
  const selectedOption = (el) => {
    const owner = formItem(el);
    if (!owner) return "";
    for (let node = el.parentElement; node && node !== owner.item; node = node.parentElement) {
      const selected = [...node.querySelectorAll(".ud__select__selector__selectItem")]
        .filter((item) => item.closest(".ud-formily-item") === owner.item);
      if (selected.length) return selected.map((item) => item.textContent.trim()).join(", ");
    }
    return "";
  };
  const radioValue = (el, selected = radios(el).find((x) => x.checked)) => {
    if (!selected) return "";
    return !selected.value || radios(el).filter((x) => x.value === selected.value).length > 1
      ? label(selected) : selected.value;
  };
  const optionDisabled = (option) => option.disabled || option.matches(".is-disabled,[aria-disabled=true]") ||
    (option.parentElement?.tagName === "OPTGROUP" && option.parentElement.disabled);
  const choiceOf = (el) => el.tagName === "SELECT" ? el.selectedOptions[0]
    : el.type === "radio" ? radios(el).find((x) => x.checked)
    : elementOptions(el)?.find((option) => option.classList.contains("selected"));
  const selectValue = (el, selected = choiceOf(el)) => {
    if (!selected || (!selected.value && selected.index === 0)) return "";
    return [...el.options].filter((option) => option.value === selected.value).length > 1
      ? selected.label : selected.value;
  };
  const cityValue = (el) => el.querySelector(".city-cascader-placeholder")
    ? "" : el.querySelector(".city-cascader-value")?.textContent.trim() ?? "";
  const value = (el) =>
    el.matches(citySelector) ? cityValue(el)
    // 尚无该选择器已选项的可靠DOM依据，搜索词不能当作已选城市。
    : atsxSelect(el)
      ? ""
      : customSearch(el)
      ? (el.readOnly && el.closest(".el-select") ? el.value : selectedOption(el))
      : el.type === "file"
      ? [...(el.files ?? [])].map((x) => x.name).join(", ")
      : el.type === "radio"
        ? radioValue(el)
        : el.tagName === "SELECT"
          ? selectValue(el)
        : el.type === "checkbox"
          ? el.checked
            ? el.value || label(el)
            : ""
          : (el.value ?? el.textContent ?? "");
  const moduleOf = (el) => {
    const root = el.closest(".applyFormModuleWrapper-windows");
    if (!root) return null;
    const right = [...root.children].filter((node) => node.classList.contains("applyFormModuleWrapper-right"));
    const titles = root.querySelectorAll(":scope > .applyFormModuleWrapper-left > .applyFormModuleWrapper-title > p.applyFormModuleWrapper-text");
    return right.length === 1 && right[0].contains(el) && titles.length === 1
      ? { root, right: right[0], title: titles[0].textContent.trim() }
      : null;
  };
  const isArrayCard = (node) => [...node.classList].some((name) => name.startsWith("apply-form-array-card__"));
  const entry = (el) => {
    // fieldset 也可能只包住行内的一个选项组，优先采用明确的重复行。
    let fieldset;
    for (let node = el.parentElement; node; node = node.parentElement) {
      if (node.matches(".module-card__body > .array-group")) {
        const rows = [...node.parentElement.querySelectorAll(":scope > .array-group")];
        return { entryId: key(node), entryIndex: rows.indexOf(node) };
      }
      if (isArrayCard(node)) {
        const module = moduleOf(el);
        const cards = module ? [...module.right.querySelectorAll('[class*="apply-form-array-card__"]')]
          .filter((card) => {
            if (!isArrayCard(card) || card.closest(".applyFormModuleWrapper-windows") !== module.root) return false;
            for (let parent = card.parentElement; parent && parent !== module.right; parent = parent.parentElement)
              if (isArrayCard(parent)) return false;
            return true;
          }) : [];
        // 数字索引只来自当前模块卡片的DOM顺序，不能用重复的表单ID。
        return { entryId: key(node), entryIndex: cards.indexOf(node) };
      }
      if (node.matches("[data-entry],.repeat-item,.education-item,.experience-item,.project-item"))
        return { entryId: key(node) };
      // 没有行标记时，单个控件（含一组单选）与外层 fieldset 的其它字段同属一行。
      if (node.tagName === "FIELDSET" && (!fieldset ||
          [...fieldset.querySelectorAll("input:not([type=hidden]),select,textarea")].every(control =>
            control === el || (el.type === "radio" && el.name && control.type === "radio" && control.name === el.name))))
        fieldset = node;
    }
    return { entryId: fieldset ? key(fieldset) : null };
  };
  const groupSelector = "fieldset,[data-section],section,[role=group],.form-section,.form-group,ul:has(>li.text),ol:has(>li.text),li.input";
  const section = (el) => {
    let nearest = moduleOf(el)?.title || "";
    const first = el.closest(groupSelector), form = el.closest("form");
    for (let group = first; group; group = group.parentElement?.closest(groupSelector)) {
      const titles = [labelledBy(group), group.getAttribute("aria-label"),
        group.querySelector(":scope > .section-header > .section-header__title")?.textContent,
        [...group.querySelectorAll("legend,h1,h2,h3,h4,h5,h6,[role=heading]")].find(
          (heading) => heading.closest(groupSelector + ",form") === group,
        )?.textContent, group.getAttribute("data-section"), ...descriptions(group)].map(hintText);
      const title = (protectedHint(group, titles) || titles.find(Boolean) || "").trim();
      // 外层决定资料属于谁；普通分组仍采用最近的标题，不借相邻子组的标题。
      if (manual(title) || otherPerson.test(title)) return title;
      if (!nearest && (group === first || !form || form.contains(group))) nearest = title;
    }
    return nearest;
  };
  const uploadScope = (el) => {
    // 一对一列表行的旧附件和回执可以与上传容器并列。
    const row = listRow(el)?.title?.parentElement;
    if (row) return row;
    let scope = el;
    for (let parent = el.parentElement; parent && !parent.matches("form,body,html"); parent = parent.parentElement) {
      if (parent.querySelectorAll("input:not([type=hidden]),textarea,select").length !== 1) break;
      scope = parent;
      if (parent.matches("fieldset,[role=group],.form-group,.ud-formily-item,.el-form-item")) break;
    }
    return scope;
  };
  const otherUpload = (el, node) => {
    const area = node.closest(".upload,.form-group,fieldset,[role=group]");
    return !!(area && !area.contains(el) && area.querySelector("input[type=file]"));
  };
  const uploadNodes = (el, scope, selector) => {
    const roots = [scope, ...el.labels, ...references(el, "aria-describedby")];
    return roots.flatMap(root => [root, ...root.querySelectorAll(selector)]);
  };
  // 明确关联的按钮可在分组外，也可能摆在另一个附件旁。只有目标唯一时才按容器关联。
  const uploadContext = (el) => {
    const scope = uploadScope(el);
    const selector = "button,[role=button],a,input[type=button],input[type=submit],input[type=image]";
    const actions = new Set(uploadNodes(el, scope, selector)
      .filter(node => node.matches(selector + ",label") && !otherUpload(el, node)));
    for (const button of document.querySelectorAll("[aria-controls]")) {
      if (button.matches("input,select,textarea") && !button.matches(selector)) continue;
      const targets = references(button, "aria-controls");
      if (targets.some(node => node === el || (node.contains(el) && node.querySelectorAll("input[type=file]").length === 1)))
        actions.add(button);
      else if (targets.some(node => node.matches("input[type=file]") || node.querySelector("input[type=file]")))
        actions.delete(button);
    }
    return { scope, actions: [...actions].filter(node => visible(node) || [...node.children].some(visible)) };
  };
  const actionHint = button => {
    const sources = [button, ...(button.labels || []), ...references(button, "aria-labelledby"), ...references(button, "aria-describedby")];
    const icons = sources.flatMap(node => [node, ...[...node.querySelectorAll("[alt],[aria-label],svg")].filter(visible)]);
    return [
      button.matches("input[type=button],input[type=submit]") ? button.value : button.innerText,
      ...labels(button), labelledBy(button), ...descriptions(button), section(button),
      ...icons.flatMap(icon => [icon.alt, icon.getAttribute("aria-label"), icon.querySelector(":scope > title")?.textContent]),
    ].join(" ");
  };
  const resumeCaption = (name) =>
    /^(?:请)?(?:(?:上传|添加|选择|替换)(?:您的|你的)?)?(?:本人|个人|求职|应聘|附件)?简历(?:附件|文件)?(?:上传)?$/.test(name) ||
    /^(?:(?:upload|attach|choose|select)(?:a|your)?)?(?:resume(?:cv)?|cv(?:resume)?|curriculumvitae)(?:file|attachment)?$/.test(name);
  const captionKey = (s) => normalize(s.normalize("NFKD").replace(/\p{M}/gu, "")).replace(/[()/_✱-]/g, "");
  const resumeUpload = (el, info, scope) => {
    const area = el.closest(".upload");
    const purpose = [info.section, ...info.hints.texts, identifiers(el),
      ...(area ? [...labels(area), labelledBy(area), ...descriptions(area)] : [])].join(" ");
    if (info.requiresPersonalAction || otherPerson.test(info.label) || otherPerson.test(purpose) || manual(purpose) ||
        /证书|证明|身份证|作品集|成绩单|推荐信|非简历|certificate|portfolio|transcript|cover letter/i.test(purpose)) return false;
    const row = listRow(el);
    if (row?.composite) return false;
    const names = [...labels(el), labelledBy(el), formItem(el)?.label, row?.title?.innerText].filter(Boolean).map(captionKey);
    const specific = names.filter((s) => !/^(?:上传|附件|文件|上传附件|上传文件|选择文件|upload|attachment|file|choosefile|selectfile)$/.test(s));
    if (specific.length) return specific.every(resumeCaption);
    const container = area && scope.contains(area) ? area : scope;
    if (container.querySelectorAll("input[type=file]").length > 1) return false;
    const heading = container.getAttribute("aria-label") || container.querySelector(":scope > legend, :scope > h2, :scope > h3, :scope > [role=heading]")?.textContent;
    return !!heading && resumeCaption(captionKey(heading));
  };
  const exampleFile = /模板|示例|template|sample/i;
  const uploadFeedback = (el, scope) => {
    const status = "output,[role=status],[role=alert],[aria-live]";
    const candidates = new Set(uploadNodes(el, scope, status + ",span"));
    if (el.id) {
      for (const output of document.querySelectorAll(`output[for~="${CSS.escape(el.id)}"]`)) candidates.add(output);
    }
    const nodes = [...candidates].filter(node => node !== scope && node instanceof HTMLElement && visible(node));
    const own = nodes.filter(node => {
      const output = node.closest("output[for]");
      if (output) return output.htmlFor.contains(el.id);
      return !otherUpload(el, node);
    });
    // 有其他附件的消息时，整行文字也包含它，不能用来判定本次上传结果。
    const files = scope.querySelectorAll("input[type=file]");
    const single = own.length === nodes.length && files.length <= 1;
    const lines = single ? (scope.innerText || "").split(/\r?\n/) : [];
    const messages = [...lines, ...own.filter(node => node.matches(status)).map(node => node.innerText)];
    const completed = /^(?:(?:文件|简历附件|简历|附件)?(?:上传成功|上传完成|已上传)|(?:(?:file|resume|attachment)\s+)?(?:uploaded(?: successfully)?|upload (?:complete(?:d)?|success(?:ful)?)))[!！。.]?$/i;
    let oldLines = lines.filter(line => line.includes("已上传"));
    // 同排多个附件时，排除其他文件框的分组、标签和回执。旧状态只用于确认替换。
    if (!single) {
      const others = [...files].filter(input => input !== el);
      const foreign = nodes.filter(node => !own.includes(node));
      for (const input of others) foreign.push(...input.labels);
      const priorText = node => {
        if (node.nodeType === Node.TEXT_NODE) return node.data;
        if (!(node instanceof HTMLElement) || foreign.includes(node)) return "";
        const shared = others.some(input => node.contains(input));
        if (shared && !node.contains(el)) return "";
        const style = getComputedStyle(node);
        if (style.display === "none" || style.visibility === "hidden") return "";
        const text = shared || foreign.some(other => node.contains(other))
          ? [...node.childNodes].map(priorText).join("") : node.innerText;
        return style.display.startsWith("inline") ? text : "\n" + text + "\n";
      };
      oldLines = priorText(scope).split(/\r?\n/).filter(line => line.includes("已上传") || completed.test(line.trim()));
    }
    const prior = [...oldLines, ...own.map(node => node.innerText)].map(text => text.trim())
      .filter(text => completed.test(text) || (!exampleFile.test(text) && /^(?:已上传(?:的?简历)?[：:]\s*.+|[^\s：:]+)\.(?:pdf|docx?)$/i.test(text)));
    return {
      prior,
      failed: el.getAttribute("aria-invalid") === "true" || messages.some(text => /上传失败|格式不支持|超过.{0,6}(限制|大小)|upload failed/i.test(text)),
      success: messages.some(text => completed.test(text.trim())),
    };
  };
  const existingUpload = (links) => links.some((link) => {
    const title = `${link.textContent.trim()} ${link.getAttribute("aria-label") || ""}`.trim();
    const reference = `${title} ${link.getAttribute("href")}`;
    return !exampleFile.test(reference) && (link.hasAttribute("download") ||
      /\.(?:pdf|docx?)(?:$|[?#\s])/i.test(reference) || /(?:(?:查看|下载|预览)(?:已上传的?|我的)?|旧|已上传的?)简历|(?:view|download|preview)\s+(?:your\s+)?(?:resume|cv)\b/i.test(title));
  });
  const uploadState = (el) => {
    const context = uploadContext(el);
    const heading = caption(el, context);
    const resume = resumeUpload(el, heading, context.scope);
    const links = context.actions.filter(node => node.matches("a[href]"));
    const { prior, ...feedback } = uploadFeedback(el, context.scope);
    const signature = JSON.stringify({
      accept: el.accept, label: heading.label, resume,
      files: [...el.files].map(({ name, size, lastModified, type }) => ({ name, size, lastModified, type })),
      existing: el.getAttribute("data-existing-file"), prior, feedback,
      links: links.map(link => [link.getAttribute("href"), link.textContent, link.getAttribute("aria-label"), link.getAttribute("download")]),
    });
    let state = uploadStates.get(el);
    if (state?.signature !== signature) {
      state = { signature, id: `${documentId}:upload:${++sequence}` };
      uploadStates.set(el, state);
    }
    const existing = !!(el.files.length || el.getAttribute("data-existing-file") || feedback.success || prior.length || existingUpload(links));
    return { id: state.id, heading, resume, feedback, existing };
  };
  const field = (el, upload = el.type === "file" && uploadState(el), heading = upload?.heading || caption(el)) => ({
    id: key(el),
    ...entry(el),
    ...heading,
    label: (el.type === "radio"
      ? el.closest("fieldset,[role=radiogroup]")?.querySelector("legend")
          ?.textContent ||
        el.closest("[role=radiogroup]")?.getAttribute("aria-label") ||
        el.name
      : heading.label
    ).slice(0, 400),
    type: unsupportedControl(el) || (el.matches(citySelector) && "city-picker") ||
      (elementOptions(el) && "element-select") || el.type || el.getAttribute("role") || el.tagName.toLowerCase(),
    ...(upload && { resumeUpload: upload.resume, uploadState: upload.id }),
    value: String(value(el)),
    required: required(el),
    disabled: disabled(el),
    options:
      el.tagName === "SELECT"
        ? [...el.options]
            .map((x) => ({ id: key(x), value: x.value, label: x.label, disabled: !!optionDisabled(x) }))
        : el.type === "radio"
          ? radios(el).map((x) => ({ id: key(x), value: x.value, label: label(x), disabled: !!x.disabled }))
          : (elementOptions(el) ?? []).map((x) => ({ id: key(x), value: x.textContent.trim(), label: x.textContent.trim(), disabled: !!optionDisabled(x) })),
    autocomplete: el.autocomplete || "",
    owned: owned.has(el),
    touched: touched.has(el),
    valid: validValue(el) && (!required(el) || !!String(value(el)).trim()),
  });
  const validValue = (el) => (el.type === "radio" ? radios(el) : [el]).every((item) =>
    (!item.validity || item.validity.valid) && item.getAttribute("aria-invalid") !== "true" &&
    !item.closest(".el-form-item.is-error"));
  const loginReason = () => {
    const inputs = [...document.querySelectorAll("input")].filter(visible);
    if (inputs.some((el) => el.type === "password"))
      return "检测到可见密码输入框，请本人确认登录状态；工具不填写密码";
    const identity = (el) =>
      ["tel", "email"].includes(el.type) ||
      /手机|电话|邮箱|phone|mobile|email/i.test(label(el));
    const code = (el) => verification(el.autocomplete) || verification(label(el));
    const loginAction = (el) =>
      visible(el) &&
      !el.closest("header,nav,[role=navigation]") &&
      /^(?:登录|登入|立即登录|登录注册|注册登录|login|signin)$/i.test(
        normalize(el.textContent || el.value).replace(/[／/]/g, ""),
      );
    const actions = [
      ...document.querySelectorAll("button,[role=button],input[type=submit]"),
    ].filter(loginAction);
    if (
      actions.some((action) => {
        const scope = action.closest("form,[role=form],dialog,[role=dialog]");
        if (!scope) return false;
        const scoped = inputs.filter((el) => scope.contains(el));
        return scoped.some(identity) && scoped.some(code);
      })
    )
      return "检测到验证码登录表单，请本人处理登录和协议；工具不会填写登录资料";
    const loginPath = /(?:^|\/)(?:login|sign[-_]?in)(?:\/|$)/i.test(
      location.pathname,
    );
    const headings = [
      ...document.querySelectorAll("h1,h2,h3,[role=heading],[role=tab]"),
    ].filter((el) => visible(el) && !el.closest("header,nav,[role=navigation]"));
    if (
      loginPath &&
      (actions.length || headings.some((el) =>
        /^(?:登录|扫码登录|二维码登录|手机(?:号|号码)?登录|邮箱登录|signin|login)$/i.test(
          normalize(el.textContent),
        ),
      ))
    )
      return "检测到明确的登录页面，请本人处理登录和协议；工具不会操作登录控件";
    return "";
  };
  const inspect = () => {
    if (!forms.size) for (const form of document.forms) forms.add(form);
    const reason = loginReason();
    return {
      documentId,
      fields: reason ? [] : [
        ...document.querySelectorAll(`input,select,textarea,[role=combobox],${citySelector}`),
      ]
        .filter(
          (el) =>
            visible(el) &&
            !el.closest(".nc-city-cascader-popover") &&
            !["hidden", "password", "submit", "button", "reset"].includes(
              el.type,
            ) &&
            (el.type !== "radio" || radios(el)[0] === el) &&
            !host.contains(el),
        )
        .slice(0, 1500)
        .map(el => field(el)),
      needsLogin: !!reason,
      loginReason: reason,
      embeddedFrames: [...document.querySelectorAll("iframe")].filter(visible)
        .length,
      url: location.origin + location.pathname,
    };
  };
  const pending = (el, reason) => {
    if (el) {
      el.style.outline = "2px solid #c62828";
      el.setAttribute("data-super-offer-pending", reason);
    }
  };
  const clearPending = (el) => {
    invalidFields.delete(el);
    if (el.hasAttribute("data-super-offer-pending")) {
      el.style.outline = "";
      el.removeAttribute("data-super-offer-pending");
    }
  };
  const safe = (packet, allowWaiting = false) =>
    location.href === mountedUrl && packet.documentId === documentId &&
    packet.generation === view.generation &&
    (view.status === "running" || (allowWaiting && view.status === "waiting")) &&
    view.connected && Date.now() - lastTick <= 6000;
  const matchesExpected = (el, expected) => {
    const current = field(el);
    return !expected || Object.entries(expected).every(([key, value]) =>
      JSON.stringify(current[key]) === JSON.stringify(value));
  };
  const identity = (el) => fieldIdentity(field(el));
  const staleField = (el) => {
    const reason = "当前字段或选项已变化，请重新检查";
    pending(el, reason);
    return { status: "stale-field", label: field(el).label, actual: String(value(el)), reason };
  };
  const rememberInvalid = (el, requiresEdit = false) =>
    invalidFields.set(el, { expected: identity(el), requiresEdit });
  const reviewInvalidFields = () => {
    if (location.href !== mountedUrl || !view.connected || Date.now() - lastTick > 6000 ||
        !["running", "waiting"].includes(view.status) || loginReason()) return;
    for (const [el, check] of invalidFields) {
      if (!el.isConnected || !visible(el) || !matchesExpected(el, check.expected)) {
        invalidFields.delete(el);
        continue;
      }
      const actual = String(value(el));
      if (disabled(el) || !validValue(el) ||
          (required(el) && !actual.trim()) || (check.requiresEdit && check.editedValue !== actual)) continue;
      invalidFields.delete(el);
      clearPending(el);
      validationResults.set(key(el), { fieldId: key(el), label: field(el).label,
        actual, status: "preserved", reason: "已回读校验通过的现有内容" });
    }
  };
  // 观察器、回读和下一步共用这次检查，等待异步恢复和结果登记完成。
  let reviewing;
  const reviewWrites = () => reviewing ??= checkWrites().finally(() => { reviewing = null; });
  const checkWrites = async () => {
    if (writes.size && loginReason()) { writes.clear(); return; }
    for (const [el, attempt] of writes) {
      if (location.href !== mountedUrl || attempt.generation !== view.generation ||
          !view.connected || Date.now() - lastTick > 6000 || !["running", "waiting"].includes(view.status)) {
        writes.delete(el);
        continue;
      }
      let actual = String(value(el)), reason = "", status = "verify";
      if (!el.isConnected || !visible(el) || disabled(el) || !matchesExpected(el, attempt.expected))
        reason = "写入后字段已变化，保留现场，请重新检查";
      else if (touched.has(el)) {
        reason = "用户已编辑，保留手改内容";
        if (validValue(el) && (!required(el) || actual.trim())) status = "preserved";
        else rememberInvalid(el);
      }
      else if (actual !== attempt.value || choiceOf(el) !== attempt.choice)
        reason = "页面随后改变了内容，保留现场，请核对";
      else if (!validValue(el)) {
        // 仅撤回仍能确认属于本代次、原控件且未被手改的这次写入。
        writes.delete(el);
        const reverted = await attempt.restore();
        if (attempt.generation !== view.generation || !view.connected) continue;
        actual = String(value(el));
        const restored = reverted && actual === attempt.before && choiceOf(el) === attempt.beforeChoice;
        if (restored && attempt.previous) owned.set(el, attempt.previous);
        else owned.delete(el);
        reason = restored ? "页面随后校验未通过，已恢复写入前内容，请核对" : "页面随后校验未通过，网站未恢复原值，请本人核对";
        status = "pending";
        rememberInvalid(el, true);
      }
      if (reason) {
        writes.delete(el);
        if (status === "preserved") clearPending(el);
        else pending(el, reason);
        validationResults.set(key(el), { fieldId: key(el), label: field(el).label, actual, status, reason });
      }
    }
  };
  const fieldMeaning = (field) => JSON.stringify([field.hasCaption ? normalize(field.label) : "",
    normalize(field.section), field.type, field.autocomplete, field.entryIndex]);
  const reviewNextForm = () => {
    const step = pendingNext;
    if (!step || !step.fields.length || step.generation !== view.generation || step.documentId !== documentId ||
        location.href !== step.url || !view.connected || Date.now() - lastTick > 6000 ||
        !["running", "waiting"].includes(view.status) || loginReason()) return;
    if (step.fields.some((el) => el.isConnected && visible(el))) return;
    const fields = inspect().fields;
    if (!fields.length || fields.some((item) => step.ids.has(item.id))) return;
    const meanings = new Set(fields.map(fieldMeaning));
    if (![...step.meanings].some((meaning) => !meanings.has(meaning)) ||
        ![...meanings].some((meaning) => !step.meanings.has(meaning))) return;
    pendingNext = null;
    send("next-form");
  };
  const validationObserver = new MutationObserver(() => { reviewWrites(); reviewNextForm(); });
  validationObserver.observe(document.documentElement, {
    attributes: true, childList: true, subtree: true,
    attributeFilter: ["aria-invalid", "disabled", "readonly", "type", "name", "required", "pattern", "value", "hidden", "style", "class"],
  });
  const write = async (packet) => {
    const el = elements.get(packet.fieldId);
    const result = {
      fieldId: packet.fieldId,
      label: el ? field(el).label : "",
      actual: el ? String(value(el)) : "",
      status: "pending",
      reason: "",
    };
    const fail = (reason) => {
      pending(el, reason);
      return { ...result, reason };
    };
    if (!safe(packet))
      return { ...result, status: "stale", reason: "任务或页面已变化" };
    const login = loginReason();
    if (login) return { ...result, reason: login, needsLogin: true };
    if (!el?.isConnected || !visible(el)) return fail("字段已消失或不可访问");
    if (!matchesExpected(el, packet.expected)) return { ...result, ...staleField(el) };
    const current = String(value(el)), city = el.matches(citySelector);
    if (city && !current) owned.delete(el);
    const previous = owned.get(el), beforeChoice = choiceOf(el);
    if (current.trim() && (packet.mode === "blank" || touched.has(el))) {
      if (!validValue(el)) {
        rememberInvalid(el);
        return fail("页面校验未通过，保留原有内容，请本人修正");
      }
      if (!touched.has(el) && previous && (packet.value == null || packet.value === ""))
        return fail("换档缺值，保留旧内容，请人工核对");
      clearPending(el);
      return { ...result, status: "preserved", reason: touched.has(el) ? "用户手动修改优先" : "补空保留非空内容" };
    }
    if (touched.has(el)) return fail("用户手动修改优先");
    if (unsupportedControl(el)) return fail("自定义选项或复合控件请本人操作，不向内部输入框写入资料");
    if (disabled(el)) return fail("字段不可写");
    if (caption(el).requiresPersonalAction)
      return fail("此项须本人在网站处理，工具不代填");
    if (packet.value == null || packet.value === "") {
      if (required(el) && !current.trim()) rememberInvalid(el, true);
      return current && previous
        ? fail("换档缺值，保留旧内容，请人工核对")
        : fail("档案缺少此项");
    }
    if (current && (!previous || previous.value !== current || previous.choice !== beforeChoice))
      return fail("原有内容或来源无法确认，已保留");
    if (
      ["checkbox", "file"].includes(el.type) ||
      (!city && !["INPUT", "TEXTAREA", "SELECT"].includes(el.tagName))
    )
      return fail("此控件需要人工选择或附件操作");
    if (el.tagName === "SELECT" && el.multiple) return fail("多选下拉请本人核对选择");
    let wanted = String(packet.value), choice, selectedCity;
    if (packet.campusType) {
      // 选择经历类型可能销毁同一行的输入框，点击前重读，包括用户特意清空的字段。
      if (current === wanted && validValue(el)) {
        clearPending(el);
        return { ...result, status: "preserved", reason: "已选相同经历类型" };
      }
      if (inspect().fields.some(f => f.id !== packet.fieldId && f.entryId === packet.expected.entryId &&
          (f.entryId || f.section === packet.expected.section) && (f.touched || f.value.trim())))
        return fail("选择经历类型可能清空本行已有内容，请本人选择");
    }
    const optionsInItem = elementOptions(el);
    const unchangedCity = (expected) => el.isConnected && visible(el) && !disabled(el) &&
      !touched.has(el) && value(el) === expected && matchesExpected(el, packet.expected) && !loginReason();
    if (city) {
      // 换档前先确认原市仍能选回。只找到省份不足以保证可恢复。
      if (current) {
        selectedCity = previous?.city && await cityOption(el, previous.city, previous.province);
        if (!safe(packet)) return { ...result, status: "stale" };
        if (!unchangedCity(current)) return { ...result, ...staleField(el) };
        if (!selectedCity) return fail("无法确认原省市可恢复，已保留原值");
      }
      if (wanted !== previous?.city) selectedCity = await cityOption(el, wanted);
      if (!safe(packet)) return { ...result, status: "stale" };
      if (!unchangedCity(current)) return { ...result, ...staleField(el) };
      if (!selectedCity) return fail("未找到唯一对应的省市，请在页面选择");
    } else if (optionsInItem) {
      const options = optionsInItem.filter((option) => !optionDisabled(option) && !option.closest("a,button,[role=button]") &&
        !option.querySelector("a,button,input,[role=button]") && option.textContent.trim() === wanted.trim());
      if (options.length !== 1) return fail("没有唯一匹配的可用选项，请本人选择");
      choice = options[0];
      wanted = choice.textContent.trim();
    } else if (el.type === "radio" || el.tagName === "SELECT") {
      const radio = el.type === "radio";
      const options = (radio ? radios(el) : [...el.options]).filter(
        (x) =>
          !(radio ? x.disabled : optionDisabled(x)) && (!radio || visible(x)) &&
          (normalize(x.value) === normalize(wanted) ||
            normalize(radio ? label(x) : x.label) === normalize(wanted)),
      );
      if (!options.length) return fail("找不到对应选项");
      if (options.length !== 1) return fail("选项存在歧义，请本人选择");
      choice = options[0];
      wanted = radio ? radioValue(el, choice) : selectValue(el, choice);
    }
    if (el.type === "month" && /^\d{4}-\d{2}-\d{2}$/.test(wanted))
      wanted = wanted.slice(0, 7);
    if ((el.type === "date" || el.closest(".el-date-editor--date")) && !/^\d{4}-\d{2}-\d{2}$/.test(wanted))
      return fail("日期缺少日，不能猜测");
    const proto =
      el.tagName === "SELECT"
        ? HTMLSelectElement.prototype
        : el.tagName === "TEXTAREA"
          ? HTMLTextAreaElement.prototype
          : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
    if (!setter) return fail("控件没有可用写入入口");
    const writeValue = (v, selected) => {
      writing = true;
      try {
        if (city) {
          if (selected?.isConnected) selected.click();
          return;
        }
        if (optionsInItem) {
          if (selected && elementOptions(el)?.includes(selected) && !optionDisabled(selected)) selected.click();
          return;
        }
        if (el.type === "radio") {
          const group = radios(el);
          if (selected && group.includes(selected)) { selected.click(); return; }
          const checked = group.find((x) => x.checked);
          if (checked) checked.checked = false;
        } else if (el.tagName === "SELECT") {
          const index = [...el.options].indexOf(selected);
          Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "selectedIndex").set.call(el, index);
        } else setter.call(el, v);
        el.dispatchEvent(new Event("input", { bubbles: true }));
        el.dispatchEvent(new Event("change", { bubbles: true }));
      } finally {
        writing = false;
      }
    };
    let reason = "";
    try {
      el.scrollIntoView({ block: "center", behavior: "instant" });
      if (!matchesExpected(el, packet.expected)) return { ...result, ...staleField(el) };
      writeValue(wanted, selectedCity?.item ?? choice);
    } catch { reason = "页面拒绝写入"; }
    if (city || optionsInItem || (String(value(el)) === wanted && validValue(el)))
      await new Promise((resolve) => setTimeout(resolve, 30));
    const actual = String(value(el));
    if (!safe(packet)) return { ...result, status: "stale", actual, reason: "任务或页面已变化" };
    if (!el.isConnected || touched.has(el)) return { ...result, status: "verify", actual, reason: "字段已变化或用户已编辑，请核对实际内容" };
    if (!matchesExpected(el, packet.expected)) return { ...result, ...staleField(el) };
    // 菜单随省份切换重建。即时和迟到校验都按原完整省市重新定位，再核对选中项和显示值。
    const restore = async () => {
      try {
        if (!city) {
          writeValue(current, beforeChoice);
          return true;
        }
        if (!safe(packet, true) || !unchangedCity(actual) ||
            (actual && actual !== wanted && actual !== selectedCity.name)) return false;
        if (!current) {
          if (!selectedCity.checked()) return false;
          const radio = selectedCity.item.control, menu = radio.closest(".cascader-menu");
          if (el.querySelector(".city-cascader-suffix")) {
            el.dispatchEvent(new MouseEvent("mouseenter"));
            await Promise.resolve();
            const clear = el.querySelector(":scope > .city-cascader-suffix.is-select > i.el-icon-circle-close");
            if (!clear || !safe(packet, true) || !unchangedCity(actual) || !selectedCity.checked()) return false;
            // 仅触发清除图标，避免冒泡到外层再次打开菜单。
            clear.dispatchEvent(new MouseEvent("click"));
          } else {
            radio.checked = false;
            // 取消勾选的 radio 仍带原城市值。用无名空值通知菜单，显示内容由网站更新。
            const empty = document.createElement("input"), wrapper = document.createElement("span");
            empty.type = "hidden";
            wrapper.append(empty);
            menu.append(wrapper);
            try { empty.dispatchEvent(new Event("change", { bubbles: true })); }
            finally { wrapper.remove(); }
          }
          await new Promise(resolve => setTimeout(resolve, 30));
          return !menu.querySelector("input:checked") && unchangedCity("");
        }
        const original = await cityOption(el, previous.city, previous.province);
        if (!original || !safe(packet, true) || !unchangedCity(actual)) return false;
        writeValue(current, original.item);
        await new Promise(resolve => setTimeout(resolve, 30));
        return original.checked() && unchangedCity(current);
      } catch { return false; }
    };
    const matches = city ? selectedCity.checked() && (actual === wanted || actual === selectedCity.name) : actual === wanted;
    if (reason || !matches || !validValue(el) || choiceOf(el) !== choice) {
      let reverted = true;
      if (actual !== current || choiceOf(el) !== beforeChoice || (city && (current || selectedCity.checked())))
        reverted = await restore();
      if (!safe(packet)) return { ...result, status: "stale" };
      const restored = String(value(el));
      if (!reason) reason = "写后回读或页面校验未通过";
      if (!reverted || restored !== current || choiceOf(el) !== beforeChoice) {
        owned.delete(el);
        reason += "，网站未恢复原值，请本人核对";
      }
      return { ...fail(reason), actual: restored };
    }
    owned.set(el, { value: actual, choice, ...(city && { city: wanted, province: selectedCity.province }) });
    writes.set(el, { generation: packet.generation, value: actual, choice,
      before: current, beforeChoice, previous, expected: identity(el),
      restore });
    clearPending(el);
    return {
      ...result,
      actual,
      status: current ? "updated" : "filled",
      reason: "已回读页面值；未确认服务端保存",
    };
  };
  // Chrome／Edge 在 click 处理器结束后用 DOMActivate 执行按钮默认动作。先用脱离页面的表单验证可拦截。
  const canGuardButton = (() => {
    const form = document.createElement("form"), button = document.createElement("button");
    button.type = "reset";
    form.append(button);
    let resets = 0;
    form.addEventListener("reset", () => resets++);
    button.click();
    button.addEventListener("DOMActivate", (event) => event.preventDefault());
    button.click();
    return resets === 1;
  })();
  const action = async (packet) => {
    if (packet.action === "next" && safe(packet)) await reviewWrites();
    if (!safe(packet)) return { status: "stale" };
    const login = loginReason();
    if (login) return { status: "pending", reason: login, needsLogin: true };
    if (packet.action === "expand") {
      for (const el of document.querySelectorAll("details:not([open])"))
        el.open = true;
      return { status: "done" };
    }
    let labels;
    if (packet.action === "add") labels = packet.labels;
    else if (packet.action === "next")
      labels = ["下一步", "下一页", "继续填写", "next"];
    else if (packet.action === "save" && packet.confirmed === true)
      labels = ["保存草稿", "暂存", "save draft"];
    else return { status: "pending", reason: "此动作须本人处理" };
    const matches = [
      ...document.querySelectorAll("button,[role=button]"),
    ].filter(
      (el) =>
        visible(el) &&
        !el.disabled &&
        labels.some((x) => normalize(el.textContent) === normalize(x)),
    );
    if (matches.length !== 1) {
      if (
        packet.action === "next" &&
        [...document.querySelectorAll("button,input[type=submit]")].some(
          (el) =>
            visible(el) &&
            /提交|投递|立即申请|submit/i.test(el.textContent || el.value),
        )
      )
        return {
          status: "final",
          reason: "检测到提交入口，已停留等待本人核对；未最终提交",
        };
      return {
        status: "pending",
        reason: "未找到唯一明确的下一步／新增／草稿入口",
      };
    }
    const el = matches[0];
    if (
      el.type === "submit" ||
      /提交|投递|申请职位|确认申请|apply|submit/i.test(el.textContent)
    )
      return { status: "pending", reason: "可能属于最终提交，交由本人处理" };
    if (
      packet.action === "next" &&
      [...document.querySelectorAll("input,textarea,select")].some(
          (x) => visible(x) && required(x) &&
            (!String(value(x)).trim() || !validValue(x)),
      )
    )
      return { status: "pending", reason: "本页必填校验未完成，请补齐后继续" };
    const nativeButton = ["BUTTON", "INPUT"].includes(el.tagName);
    if (nativeButton && !canGuardButton)
      return { status: "pending", reason: "当前浏览器无法安全触发此按钮，请本人在网页操作" };
    if (packet.action === "next") {
      reviewInvalidFields();
      const currentFields = inspect().fields, fields = currentFields.map((item) => elements.get(item.id));
      if (currentFields.some(f => f.type === "city-picker" && !f.valid))
        return { status: "pending", reason: "省市校验未通过，请核对后继续" };
      pendingNext = { generation: packet.generation, documentId, url: location.href,
        fields, ids: new Set(fields.map(key)), meanings: new Set(currentFields.map(fieldMeaning)) };
    }
    let blocked = false;
    const guard = (event) => {
      if (["submit", "image", "reset"].includes(el.type)) {
        event.preventDefault();
        blocked = true;
      }
    };
    if (nativeButton) el.addEventListener("DOMActivate", guard, true);
    try { el.click(); }
    finally { if (nativeButton) el.removeEventListener("DOMActivate", guard, true); }
    if (blocked) {
      pendingNext = null;
      return { status: "pending", reason: "按钮会提交或重置表单，已阻止，请本人核对" };
    }
    return { status: "done" };
  };
  const onNavigate = (event) => {
    if (!pendingNext || !event.isTrusted) return;
    if (event.userInitiated || !["push", "replace"].includes(event.navigationType)) {
      pendingNext = null;
      return;
    }
    if (pendingNext.generation === view.generation &&
        pendingNext.documentId === documentId && ["running", "waiting"].includes(view.status) &&
        new URL(event.destination.url).origin === location.origin) {
      send("next-destination", { url: event.destination.url });
      pendingNext = null;
    }
  };
  globalThis.navigation?.addEventListener("navigate", onNavigate);
  globalThis.__superOffer = {
    documentId,
    inspect,
    write,
    action,
    update(next) {
      lastTick = Date.now();
      if (next.generation !== view.generation || !next.connected ||
          !["running", "waiting"].includes(next.status)) {
        writes.clear();
        validationResults.clear();
        pendingNext = null;
      }
      if (!next.connected || !["running", "waiting"].includes(next.status)) invalidFields.clear();
      view = next;
      overlay.update(next);
      return true;
    },
    async reconcile(packet) {
      if (packet.documentId !== documentId || packet.generation !== view.generation ||
          !["running", "waiting"].includes(view.status)) return [];
      await reviewWrites();
      if (packet.generation !== view.generation) return [];
      reviewInvalidFields();
      reviewNextForm();
      const results = [...validationResults.values()];
      validationResults.clear();
      return results;
    },
    formAnchor() {
      const previous = new URL(mountedUrl), current = new URL(location.href);
      if (previous.origin !== current.origin || previous.pathname !== current.pathname || previous.search !== current.search)
        return false;
      const inOriginalForm = (hash) => {
        let name;
        try { name = decodeURIComponent(hash.slice(1)); } catch { return false; }
        if (!name || /^[\/!]/.test(name) || /[?=]/.test(name)) return false;
        const targets = [...document.querySelectorAll("[id],[name]")]
          .filter((el) => el.id === name || el.getAttribute("name") === name);
        return targets.length === 1 && [...forms].some((form) => form.isConnected && (form === targets[0] || form.contains(targets[0])));
      };
      const original = new URL(originalUrl);
      const atTop = !current.hash && (!original.hash || inOriginalForm(original.hash)) && previous.hash &&
        inOriginalForm(previous.hash) && [...forms].some((form) => form.isConnected);
      if ((previous.hash && !inOriginalForm(previous.hash)) || (!atTop && !inOriginalForm(current.hash))) return false;
      mountedUrl = location.href;
      return true;
    },
    controlPoint: overlay.controlPoint,
    fieldState(id) {
      const el = elements.get(id);
      return el?.isConnected ? field(el) : null;
    },
    mark(packet) {
      if (!safe(packet)) return { status: "stale", actual: "", reason: "任务或页面已变化" };
      const login = loginReason();
      if (login) return { status: "pending", actual: "", needsLogin: true, reason: login };
      const el = elements.get(packet.fieldId);
      if (!el?.isConnected) return { status: "pending", actual: "", reason: "字段已消失或不可访问" };
      if (!matchesExpected(el, packet.expected)) return staleField(el);
      const actual = String(value(el));
      if (!validValue(el)) {
        const reason = "页面校验未通过，保留原有内容，请本人修正";
        pending(el, reason);
        rememberInvalid(el);
        return { status: "pending", actual, reason };
      }
      if (actual.trim() && !packet.reviewRow) {
        clearPending(el);
        return { status: "preserved", actual, reason: packet.reason };
      }
      pending(el, packet.reason);
      return { status: "pending", actual, reason: packet.reason };
    },
    uploadTarget(packet) {
      const el = elements.get(packet.fieldId);
      if (!safe(packet) || !el?.isConnected || el.type !== "file")
        return { ready: false, reason: "上传入口或任务已变化" };
      const login = loginReason();
      if (login) return { ready: false, reason: login, needsLogin: true };
      const upload = uploadState(el);
      const info = { label: upload.heading.label.slice(0, 400), actual: value(el) };
      const unavailable = (reason) => { pending(el, reason); return { ...info, ready: false, reason }; };
      if (!packet.expectedUploadState || packet.expectedUploadState !== upload.id)
        return { ...unavailable("上传入口或已有附件已变化，请重新检查并确认"), stale: true };
      if (!visible(el) || el.disabled) return unavailable("上传入口当前不可用");
      if (!upload.resume) return unavailable("未确认是简历上传入口，请本人核对附件用途");
      if (touched.has(el))
        return unavailable("用户已修改附件，请人工处理");
      if (!packet.confirmed && upload.existing) return unavailable("已有附件，需确认替换");
      const marker = `${documentId}_${packet.fieldId}`;
      el.setAttribute("data-super-offer-upload", marker);
      return { ...info, ready: true, marker, accept: el.accept, feedback: upload.feedback };
    },
    element(id) {
      return elements.get(id);
    },
    uploaded({ fieldId, name, previousFeedback }) {
      const el = elements.get(fieldId);
      const actual = el?.files?.[0]?.name;
      if (!el?.isConnected || actual !== name) {
        pending(el, "附件回读失败");
        return { status: "pending", reason: "附件回读失败" };
      }
      const feedback = uploadFeedback(el, uploadScope(el));
      if (feedback.failed && !previousFeedback?.failed) {
        pending(el, "网站报告附件上传失败");
        return { status: "pending", actual, reason: "网站报告附件上传失败" };
      }
      if (feedback.success && !feedback.failed && !previousFeedback?.success) {
        owned.set(el, { value: actual });
        el.style.outline = "";
        el.removeAttribute("data-super-offer-pending");
        return {
          status: "filled",
          actual,
          reason: "附件名和可见上传完成状态已核对",
        };
      }
      return {
        status: "verify",
        actual,
        reason: "已选择文件，仍需核对网站上传完成状态",
      };
    },
    dispose(packet) {
      if (packet && packet.documentId !== documentId) return [];
      // 只收已经发生的校验结果；撤权后不再为断开操作改动网页内容。
      const results = packet?.documentId === documentId && packet.generation === view.generation &&
        ["running", "waiting"].includes(view.status) ? [...validationResults.values()] : [];
      view = { ...view, generation: "", status: "stopped", connected: false };
      overlay.dispose();
      observer.disconnect();
      validationObserver.disconnect();
      writes.clear();
      validationResults.clear();
      invalidFields.clear();
      pendingNext = null;
      globalThis.navigation?.removeEventListener("navigate", onNavigate);
      document.removeEventListener("click", onUserClick, true);
      document.removeEventListener("input", onInput, true);
      document.removeEventListener("change", onInput, true);
      if (panelFace) document.fonts.delete(panelFace);
      host.remove();
      delete globalThis.__superOffer;
      return results;
    },
  };
  // 网站对话框、隐藏容器等可能挡住入口。此时保留客户端，避免用户找不到控制面板。
  if (!overlay.reachable()) {
    globalThis.__superOffer.dispose();
    return false;
  }
  send("ready");
  return true;
}
