import { FIELD_GROUPS } from "./profile.ts";

const normalize = (value) =>
  String(value || "")
    .replace(/[\s:：*＊✱()（）/]/g, "")
    .toLowerCase();
const groupWords = {
  education: /教育|学历|education/i,
  intentions: /意向|求职|期望/i,
  projects: /项目|project/i,
  campus: /在校经历|校园经历|校园实践/,
  awards: /获奖|奖项|奖励/,
  languages: /外语能力|外语经历/,
  computerSkills: /计算机技能/,
  experience: /工作|实习|职业|employment|experience/i,
  certificates: /证书|资格证|certificate/i,
  skills: /技能|语言|skill/i,
  papers: /论文期刊|发表论文/,
  patents: /专利/,
  portfolio: /作品集/,
  competitions: /竞赛/,
};
export const otherPerson = /联系人|联络人|推荐人|内推人|介绍人|导师|指导老师|班主任|上级|证明人|担保人|监护人|家庭成员|家庭情况|家庭信息|家属|亲属|亲友|家人|配偶|父亲|母亲|父母|其他人|他人|emergency[\s_-]*contact|\b(?:emergency|referees?|references?|referr(?:er|al)s?|recommend(?:er|ation)s?|advis[oe]rs?|mentors?|supervisors?|guardians?|family|spouse|parents?)\b/i;
const fieldName = text => normalize(text).replace(/(?:选填|必填|optional|required)$/, "");
const contactType = ({ key }) => ({
  emergencyName: "name", emergencyPhone: "phone", advisor: "name", referenceName: "name", referencePhone: "phone",
})[key] ?? key;
const groups = FIELD_GROUPS.filter((group) => group.key !== "answers");
export const repeated = new Set(groups.filter((g) => g.repeat).map((g) => g.key));
const titles = new Map();
const byLabel = new Map();
for (const group of groups) {
  for (const title of [group.label, ...(group.aliases ?? [])])
    titles.set(normalize(title), group.key);
  for (const field of group.fields) {
    const names = new Set([field.label, ...field.aliases].map(normalize));
    for (const name of names) {
      const matches = byLabel.get(name) ?? [];
      matches.push({ group: group.key, key: field.key });
      byLabel.set(name, matches);
    }
  }
}
export function inferMappings(fields, family = []) {
  const entries = new Map();
  const mapped = fields.map((field) => {
    const markPersonal = reason => ({ ...field, path: null, requiresPersonalAction: true, reason });
    if (field.requiresPersonalAction) return markPersonal("此项须本人在网站处理，工具不代填");
    if (field.type === "file")
      return { ...field, path: null, reason: field.resumeUpload ? "使用档案的配套简历" : "未确认是简历上传入口，请本人核对附件用途" };
    if (["custom-select", "composite"].includes(field.type))
      return markPersonal("自定义选项或复合控件请本人操作，不向内部输入框写入资料");
    const title = titles.get(normalize(field.section));
    let group = title ?? Object.keys(groupWords).find((key) => groupWords[key].test(field.section));
    const name = fieldName(field.label);
    // 家庭成员只用明确分组里的独立行，联系人只认带身份的完整字段名。
    if ((otherPerson.test(field.section) && !(title === "family" && field.entryId)) ||
        (otherPerson.test(field.label) && !byLabel.get(name)?.some(item => item.group === title)))
      return markPersonal("此处涉及其他人的资料，请本人核对");
    const candidates = (byLabel.get(name) ?? []).filter((item) => {
      if (group) return item.group === group;
      if (item.group === "family" || name === "描述" || name === "说明") return false;
      return true;
    });
    if (name === "描述" && group === "projects" && field.type === "textarea" &&
        field.entryId && Number.isInteger(field.entryIndex) && field.entryIndex >= 0)
      candidates.push({ group: "projects", key: "description" });
    // autocomplete 描述数据类型；明确的题目或经历区块优先于这个提示。
    if (!candidates.length && (!group || group === "basic") && field.autocomplete &&
        (field.hasCaption === false || name === normalize(field.autocomplete) || /^(?:请输入|请填写|请选择)$/.test(name))) {
      const key = {
        name: "name",
        email: "email",
        tel: "phone",
        bday: "birthDate",
        sex: "gender",
      }[field.autocomplete];
      if (key) candidates.push({ group: "basic", key });
    }
    if (candidates.length !== 1)
      return {
        ...field,
        path: null,
        reason: "字段语义不明确，需要匹配或人工处理",
      };
    const item = candidates[0];
    const other = item.group === "family" || otherPerson.test(field.label);
    if (field.hints && (item.group === "basic" || other)) {
      for (const hint of [...field.hints.texts, field.type, field.autocomplete?.split(/\s+/).at(-1)]) {
        if (other && /本人|应聘[者人]|申请人|候选人/.test(hint)) return markPersonal("填写对象不一致，请本人核对");
        const text = fieldName(hint).replace(/^(?:请输入|请填写|请选择)?[您你]?(?:本人|应聘[者人]|申请人|候选人|用于接收(?:短信|邮箱|邮件)?验证码)?的?/, "");
        if (!text || text === "说明" || text === "描述") continue;
        // 说明可能含必填标记、示例或多个提示。只用来排除冲突，不能据此猜测档案值。
        const terms = byLabel.has(text) ? [text] : hint.match(/姓名|手机(?:号码?)?|(?:联系)?电话|(?:电子)?邮箱|\b(?:name|phone|tel|email)\b/gi) ?? [];
        if ((field.hints.list && !byLabel.has(text) && text.endsWith(name)) ||
            terms.some(term => !byLabel.get(normalize(term))?.some(match => contactType(match) === contactType(item))))
          return markPersonal("字段与输入提示不一致，请本人核对");
      }
    }
    group = item.group;
    const groupEntries = entries.get(group) || [];
    entries.set(group, groupEntries);
    const entryId = field.entryId || "unmarked";
    if (!groupEntries.includes(entryId)) groupEntries.push(entryId);
    if (repeated.has(group) && field.entryIndex === -1)
      return { ...field, path: null, reason: "无法确认重复经历所属模块，请人工核对" };
    const index = Number.isInteger(field.entryIndex) && field.entryIndex >= 0
      ? field.entryIndex : groupEntries.indexOf(entryId);
    const path = repeated.has(group)
      ? `${group}.${index}.${item.key}`
      : `${group}.${item.key}`;
    return { ...field, path, group, index, reason: "" };
  });
  matchFamilyRows(mapped, family);
  for (const field of mapped)
    if (field.path && repeated.has(field.group)) {
      if (mapped.filter((x) => x.path === field.path).length > 1) {
        for (const other of mapped.filter((x) => x.path === field.path)) {
          other.reason = "无法确认重复经历的条目边界，请人工核对";
          other.path = null;
        }
      }
    }
  return mapped;
}
// 空白行沿用档案顺序。已有身份线索时先核对整行，不能用网页行号替代成员身份。
function matchFamilyRows(fields, family) {
  const familyFields = fields.filter(f => f.entryId && titles.get(normalize(f.section)) === "family");
  if (!familyFields.length) return;
  const rows = Map.groupBy(familyFields, f => f.entryId);
  const keys = new Map(familyFields.map(f => [f, f.path?.split(".")[2]]));
  const matches = new Map();
  for (const row of rows.values()) {
    const unclear = row.some(f => !f.path && /关系|称谓|姓名|电话|手机/.test(f.label));
    if (!unclear && !row.some(f => f.touched || f.value?.trim())) continue;
    const known = row.filter(f => f.value?.trim() && ["name", "relation", "phone"].includes(keys.get(f)));
    const candidates = !unclear && known.length ? family.filter(member => known.every(f => {
      const expected = member[keys.get(f)]?.trim();
      return expected && (expected === f.value.trim() ||
        f.options?.some(o => o.value === f.value && o.label.trim() === expected));
    })) : [];
    matches.set(row, candidates.length === 1 ? candidates[0] : null);
  }
  if (!matches.size) return;
  const assigned = [...matches.values()];
  const remaining = family.filter(member => !assigned.includes(member));
  for (const row of rows.values()) {
    const member = matches.has(row) ? matches.get(row) : remaining.shift();
    const unique = member && assigned.indexOf(member) === assigned.lastIndexOf(member);
    for (const field of row) {
      if (field.group !== "family") continue;
      field.path = unique ? `family.${family.indexOf(member)}.${keys.get(field)}` : null;
      if (!unique) field.reason = "无法唯一确认家庭成员，请本人核对本行";
    }
  }
}
export function readValue(data, path) {
  if (!path || !/^\w+\.(?:\d+\.)?\w+$/.test(path)) return null;
  const keys = path.split(".");
  const group = groups.find((g) => g.key === keys[0]);
  if (!group || group.repeat !== (keys.length === 3) || !group.fields.some(f => f.key === keys.at(-1))) return null;
  let value = data;
  for (const key of keys) value = value?.[key];
  if (keys[0] === "intentions" && keys.length === 2) {
    const legacy = { roles: "role", cities: "city", availableFrom: "availableDate" }[keys[1]];
    // 仅旧档案缺少当前字段时兼容旧键；本人清空后不取回过期内容。
    if (legacy && !Object.hasOwn(data?.intentions ?? {}, keys[1]))
      value = data?.intentions?.[legacy];
  }
  return typeof value === "string" && value.trim() ? value : null;
}
export const addLabels = Object.fromEntries(groups.filter((g) => g.repeat).map(({ key, label }) =>
  [key, [`新增${label}`, `添加${label}`, `继续添加${label}`]],
));
addLabels.education.push("添加教育");
addLabels.experience.push("新增实习经历", "添加实习经历");
addLabels.projects.push("添加项目");
addLabels.certificates.push("新增证书", "添加证书");
addLabels.awards.push("添加奖励");
