import { emptyProfile, type Fields, type ProfileData } from "./types.ts";
import { FIELD_GROUPS, type FieldDefinition, type FieldGroup } from "../browser/profile.ts";

export { FIELD_GROUPS };
export interface Suggestion {
  path: string;
  label: string;
  value: string;
  evidence: string;
  previous: string;
  choice: "pending" | "keep" | "save" | "once";
}
export function sameProfileData(a: ProfileData, b: ProfileData): boolean {
  const ordered = (_key: string, value: unknown) =>
    value && typeof value === "object" && !Array.isArray(value)
      ? Object.fromEntries(
          Object.entries(value).sort(([a], [b]) => a.localeCompare(b)),
        )
      : value;
  return JSON.stringify(a, ordered) === JSON.stringify(b, ordered);
}
export function readField(data: ProfileData, path: string): string {
  const [group, index, field] = path.split(".");
  const value = data[group as keyof ProfileData];
  return Array.isArray(value)
    ? (value[Number(index)]?.[field] ?? "")
    : typeof value === "object" && value
      ? (value[index] ?? "")
      : "";
}
export function writeField(
  data: ProfileData,
  path: string,
  value: string,
): ProfileData {
  const result = { ...emptyProfile(), ...structuredClone(data) };
  const [groupKey, index, field] = path.split(".");
  const group = FIELD_GROUPS.find((g) => g.key === groupKey);
  if (
    !group ||
    !group.fields.some((f) => f.key === (group.repeat ? field : index))
  )
    throw new Error("未知档案字段");
  const target = result[group.key];
  if (group.repeat && Array.isArray(target)) {
    const row = Number(index);
    if (!Number.isInteger(row) || row < 0 || row >= 200)
      throw new Error("条目标识无效");
    while (target.length <= row) target.push({});
    target[row][field] = value;
  } else if (!Array.isArray(target)) target[index] = value;
  return result;
}
export function applySuggestions(
  data: ProfileData,
  suggestions: Suggestion[],
  overrides: Fields = {},
) {
  let saved = structuredClone(data);
  const once = { ...overrides };
  for (const suggestion of suggestions) {
    if (suggestion.choice === "save" || suggestion.choice === "keep")
      delete once[suggestion.path];
    if (suggestion.choice === "save")
      saved = writeField(saved, suggestion.path, suggestion.value);
    if (suggestion.choice === "once") once[suggestion.path] = suggestion.value;
  }
  return {
    saved,
    once,
    pending: suggestions.filter((s) => s.choice === "pending"),
  };
}
export function materializeSelection(
  data: ProfileData,
  overrides: Fields,
): ProfileData {
  return Object.entries(overrides).reduce(
    (current, [path, value]) => writeField(current, path, value),
    structuredClone(data),
  );
}

const fieldNames = (field: FieldDefinition) => [field.label, ...field.aliases];
const exampleIntro = /(?:(?:例如|比如)(?:以下|如下)?|(?:示例|样例|举例)(?:中展示|为|是|如下|\s*[：:]))\s*[：:]?$/;

// 学历和学位分别保存。只有一栏时，已知的不同层次也能排除同名学校的另一条经历。
function educationLevel(row: Fields) {
  const value = row.degree || row.academicDegree || "";
  if (/博士/.test(value)) return "博士";
  if (/硕士|MBA/.test(value)) return "硕士";
  if (/本科|学士/.test(value)) return "本科";
}

// 只检查识别完标签、遮住引号后剩下的文字，不能用疑似标签匹配旧经历。
function hasUnparsedLabel(text: string, group: FieldGroup, field?: FieldDefinition): boolean {
  if (!/[：:]/.test(text)) return false;
  const title = field?.key === "thesis" || (group.key === "papers" && field === group.fields[0]);
  if (field && !field.multiline && !title &&
      /(?:^|\s)[^\s：:]*[\p{L}）)]\s*[：:](?!\/\/)/u.test(text)) return true;
  const parts = text.split(/[：:]/);
  return parts.slice(0, -1).some((part, index) => {
    const prefix = part.trimEnd();
    // “邮箱1”等只提示核对，不能猜测哪个编号属于本人。
    const compact = prefix.replace(/\s/g, "");
    const unnumbered = /\p{N}$/u.test(compact) ? compact.replace(/[_-]?\p{N}+$/u, "") : compact;
    return group.fields.some(f => {
      const names = fieldNames(f);
      if (compact !== unnumbered && names.some(name => unnumbered.endsWith(name))) return true;
      // 独立的未知栏，以及“学历层次”“学 历”等写法只触发核对。
      if (!field || (!title && f.key === "degree")) return names.some(name => compact.includes(name));
      if (title && (f.key === "degree" || f.key === "academicDegree")) {
        // 区分“学历教育改革：未来方向”和“学历层次：硕士”等疑似分栏。
        const label = compact.replace(/[（(][^（）()]*[）)]$/, "").replace(/(?:层次|级别|类别|类型)$/, "");
        const value = parts[index + 1].trim().replace(/[（(][^（）()]*[）)]$/, "").trimEnd();
        const degree = f.choices?.includes(value) || /^(?:[博硕]士|研究生)$/.test(value);
        return names.some(name => label.endsWith(name) || (degree && compact.includes(name)));
      }
      if (field.multiline && field.key !== "courses" && f !== group.fields[0]) return false;
      return names.some(name =>
        prefix.endsWith(name) && !/[\s.?&#=]/.test(prefix.at(-name.length - 1) ?? ""),
      );
    });
  });
}

export function parseSuggestions(
  text: string,
  existing: ProfileData = emptyProfile(),
  onAmbiguous?: (entry: string) => void,
): Suggestion[] {
  const suggestions: Suggestion[] = [];
  const basic = FIELD_GROUPS[0];
  let group = basic;
  let row = 0;
  let entry: { field: FieldDefinition; value: string; evidence: string }[] = [];
  const entryLines = new Map<string, boolean>();
  const leading: typeof entry = [];
  const identity = [
    "degree", "academicDegree", "major", "title", "type", "role", "url", "issuer", "relation", "certificate", "number",
  ];
  const identifies = (item: { field: FieldDefinition }) => identity.includes(item.field.key);
  const nextRows: Record<string, number> = {};
  const matchedRows = new Set<string>();
  const add = (
    g: FieldGroup,
    field: FieldDefinition,
    value: string,
    evidence: string,
  ) => {
    if (!value.trim()) return;
    const path = `${g.key}.${g.repeat ? `${row}.` : ""}${field.key}`;
    if (suggestions.some((s) => s.path === path)) return;
    const previous = readField(existing, path);
    if (previous === value.trim()) return;
    suggestions.push({
      path,
      label: `${g.label}${g.repeat ? ` ${row + 1}` : ""} · ${field.label}`,
      value: value.trim(),
      evidence,
      previous,
      choice: previous ? "pending" : "save",
    });
  };
  const flush = () => {
    for (const { evidence } of leading.splice(0)) entryLines.set(evidence, true);
    // 不能用缺了学历等身份信息的半条经历匹配旧档案。
    if ([...entryLines.values()].includes(true)) {
      onAmbiguous?.([...entryLines.keys()].join("\n"));
      entry = [];
    }
    entryLines.clear();
    if (!entry.length) return;
    if (!group.repeat) {
      add(group, entry[0].field, entry.map(item => item.value).join("\n"), entry.map(item => item.evidence).join("\n"));
      entry = [];
      return;
    }
    const fields = Object.fromEntries(
      entry.map((item) => [item.field.key, item.value]),
    );
    const firstKey = group.fields[0].key;
    const rows = (existing[group.key] ?? []) as Fields[];
    let matches = rows
      .map((value, index) => ({ value, index }))
      .filter(
        ({ value, index }) =>
          fields[firstKey] && value[firstKey] === fields[firstKey] &&
          !matchedRows.has(`${group.key}.${index}`),
      );
    if (matches.length) {
      const multiple = matches.length > 1;
      // 唯一经历的日期仍可作为待确认修订；多候选才用日期辅助定位。
      const keys = multiple ? [...identity, "startDate", "date"] : identity;
      const level = educationLevel(fields);
      matches = matches.filter(({ value }) => {
        const previous = educationLevel(value);
        return (!level || !previous || level === previous) && keys.every(
          (key) => !fields[key] || !value[key] || fields[key] === value[key],
        );
      });
      if (matches.length > 1) {
        // 重导时优先认出已保存的完整条目，空字段不能作为精确匹配的依据。
        matches = matches.filter(({ value }) => entry.every(item => value[item.field.key] === item.value));
      }
      if (multiple && matches.length !== 1) {
        onAmbiguous?.(`${group.label}：${fields[firstKey]}`);
        entry = [];
        return;
      }
    }
    if (!fields[firstKey]) {
      onAmbiguous?.(`${group.label}：缺少${group.fields[0].label}`);
    } else {
      row = matches[0]?.index ?? (nextRows[group.key] ?? rows.length);
      if (!matches.length) nextRows[group.key] = row + 1;
      matchedRows.add(`${group.key}.${row}`);
      for (const item of entry) add(group, item.field, item.value, item.evidence);
    }
    entry = [];
  };
  const contacts = [
    ["email", /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi],
    ["phone", /(?<!\d)1[3-9]\d(?:[\t \u00a0-]?\d{4}){2}(?!\d)/g],
  ] as const;
  const contactLines: string[] = [];
  let contactSection: "heading" | "details" | undefined;
  // 引用中的换行、标签和分隔符都是正文。英文词内和缩写年份的撇号不成对。
  const mask = (value: string) => "_".repeat(value.length);
  const masked = text.replace(/(?<=\p{Script=Latin})'(?=\p{Script=Latin})|(?<=\p{Script=Latin}\s+)'(?=\d{2}\b)/gu, "_")
    .replace(/「[^「」]*」|『[^『』]*』|“[^“”]*”|‘[^‘’]*’|《[^《》]*》|"[^"]*"|(?<!\p{Script=Latin})'[^']*'/gu, mask)
    .replace(/(?<!可)以(?=[\s；;|｜]+[^\s；;|｜：:]+[：:])[^。！？]*?为例/g, mask);
  const lines = Array.from(masked.matchAll(/[^\r\n]+/g), ({ 0: part, index }) => {
    const original = text.slice(index, index + part.length);
    const line = original.trim();
    const title = line.replace(/[：:]$/, "");
    const heading = FIELD_GROUPS.find((item) => item.label === title || item.aliases?.includes(title));
    return { original, line, heading, layout: part.trim() };
  });
  const sections = lines.filter(item => item.heading);
  let nextSection = 0;
  for (const { original, line, heading, layout } of lines) {
    if (!line) continue;
    if (heading) {
      flush();
      group = heading;
      nextSection++;
      contactSection = undefined;
      continue;
    }
    const paragraph = line.match(/^(自我评价|兴趣爱好)[：:]\s*(.+)$/);
    if (paragraph) {
      flush();
      group = FIELD_GROUPS.find((item) => item.label === paragraph[1])!;
      entry.push({ field: group.fields[0], value: paragraph[2], evidence: original });
      continue;
    }
    if (group.fields.length === 1) {
      if (!/[：:]/.test(line)) entry.push({ field: group.fields[0], value: line, evidence: original });
      continue;
    }
    let contactStart = -1;
    if (group.key === "basic") {
      // 联系人小节的“姓名、电话”和证件号等数字不能当作本人的联系方式。
      const contact = line.match(/紧急联系人|联系人|证明人|推荐人|监护人|家庭成员|家庭情况|家属|父亲|母亲|配偶|哥哥|姐姐|弟弟|妹妹|妻子|丈夫|儿子|女儿|关系(?=\s*[：:])/);
      if (contact?.index === 0 && /^(?:信息|资料)?\s*[：:]?$/.test(line.slice(contact[0].length)))
        contactSection = "heading";
      if (contactSection === "heading") continue;
      contactStart = contact?.index ?? -1;
      if (contactSection && contactStart < 0) {
        onAmbiguous?.(original);
        continue;
      }
      if (contactStart < 0 && !/[：:]|证件|^QQ(?:号|\s|\d)/i.test(line))
        contactLines.push(original);
    }
    const pieces = [...layout.matchAll(/[^\s；;|｜][^；;|｜]*/g)];
    let ambiguous = false;
    let explicitContact = false;
    let skippedEntryLabel = false;
    let fields = pieces.flatMap(({ 0: piece, index: offset }) => {
      const labels: { field: FieldDefinition; labelStart: number; valueStart: number }[] = [];
      // PDF 可能在“成绩 / GPA”等标签中插入多个空格。只归一化标签，保留原值。
      for (const match of piece.matchAll(/(^|(?<=\S)\s+)([^\s：:]+(?:\s+\/\s+[^\s：:]+)?)\s*[：:]/g)) {
        const key = match[2].replace(/\s+/g, " ");
        const field = group.fields.find(f => fieldNames(f).includes(key));
        if (!field) continue;
        const previous = labels.at(-1);
        const valueStart = match.index + match[0].length;
        // 只保护直接引出的示例。新的条目标识和课程后的绩点可用单个空格分隔。
        if (previous?.field.multiline && previous.field !== group.fields[0]) {
          const body = piece.slice(previous.valueStart, match.index);
          const tail = piece.slice(valueStart);
          const example = exampleIntro.test(body);
          const placeholder = /^\s*(?:示例|样例)值(?:\s|$)/.test(tail) ||
            (/(?:示例|样例|举例)$/.test(body) && /^\s*(?:虚构|待填)/.test(tail));
          if (example || placeholder) {
            if (example && field === group.fields[0]) ambiguous = true;
            skippedEntryLabel ||= field === group.fields[0] && match[1] !== " ";
            continue;
          }
          const courseGrade = previous.field.key === "courses" && field.key === "gpa";
          if (match[1] === " " && field !== group.fields[0] && !courseGrade) ambiguous = true;
        }
        if (skippedEntryLabel) ambiguous = true;
        // 只有首个联系人标记就是专用标签时，才保留它之前的本人字段。
        if (field.key.startsWith("emergency"))
          explicitContact ||= offset + match.index + match[1].length === contactStart;
        else if (contactStart >= 0 && offset + match.index > contactStart) ambiguous = true;
        labels.push({ field, labelStart: match.index, valueStart });
      }
      // 不从“父亲姓名：… 电话：…”等未识别的片段中提取本人信息。
      if (labels[0]?.labelStart) ambiguous = true;
      if (!labels.length && hasUnparsedLabel(piece, group)) ambiguous = true;
      return labels.map(({ field, valueStart }, i) => {
        const end = labels[i + 1]?.labelStart ?? piece.length;
        const value = line.slice(offset + valueStart, offset + end).trim();
        if (hasUnparsedLabel(piece.slice(valueStart, end), group, field)) ambiguous = true;
        return { field, value, evidence: original };
      });
    });
    if (!group.repeat) {
      // 联系人明细可延续到下一行。未另列本人小节时，完整的家属行只影响本行。
      if (contactStart >= 0) {
        const complete = fields.some(({ field, value }) => value && ["phone", "email", "emergencyPhone"].includes(field.key))
          || contacts.some(([, pattern]) => line.match(pattern)) || /(?<!\d)0\d{2,3}[- ]\d{7,8}(?!\d)/.test(line);
        contactSection = sections[nextSection]?.heading === basic || !complete ? "details" : undefined;
      }
      if (ambiguous || (contactStart >= 0 && !explicitContact)) {
        onAmbiguous?.(original);
        continue;
      }
      // 按整行核对同一字段的所有别名，只跳过取值冲突的字段。
      const values = new Map<FieldDefinition, string | null>();
      for (const { field, value } of fields) {
        if (!value) continue;
        values.set(field, values.has(field) && values.get(field) !== value ? null : value);
      }
      if ([...values.values()].includes(null)) onAmbiguous?.(original);
      for (const [field, value] of values) if (value) add(group, field, value, original);
      continue;
    }
    const first = group.fields[0];
    const firstKeyIndex = fields.findIndex(({ field }) => field === first);
    // 分号、竖线或换行后的示例也属于原来的正文，不能用其中的标签另建经历。
    const example = fields.some((_, i) => {
      const previous = i ? fields[i - 1] : entry.at(-1);
      return previous?.field.multiline && exampleIntro.test(previous.value);
    });
    if (example || (ambiguous && firstKeyIndex < 0)) {
      entryLines.set(original, true);
      continue;
    }
    const sameColumns = (start: number) => entry.every((item, i) => fields[start + i]?.field === item.field);
    if (entry.some(item => item.field === first)) {
      const prefix = firstKeyIndex < 0 ? fields : fields.slice(0, firstKeyIndex);
      const changed = prefix.filter(({ field, value }) => entry.some(item => item.field === field && item.value !== value));
      // 另一日期可能是下一条的前置字段。等新标识出现再换条，否则整条核对。
      if (firstKeyIndex < 0 && (leading.length || changed.length) && !changed.some(identifies)) {
        for (const item of fields) leading.push(item);
        continue;
      }
      if (leading.length || changed.length || (firstKeyIndex > 0 && prefix.some(({ field }) => !field.multiline))) {
        const before = leading.concat(prefix);
        fields = leading.splice(0).concat(fields);
        // 只有日期的旧条目碰到前置学历，或前置日期又与上一条相同，归属可能不唯一。
        if (firstKeyIndex >= 0 && !sameColumns(0) && (
          (entry.length > 1 && !entry.some(identifies) && before.some(identifies)) ||
          before.some(item => entry.some(other => other.field === item.field && other.value === item.value))
        )) {
          for (const item of fields) entryLines.set(item.evidence, true);
          continue;
        }
        flush();
      }
    }
    for (const [index, item] of fields.entries()) {
      const prior = entry.find(other => other.field === item.field);
      if (prior) {
        // 相邻的同名标识只记一次。同排重复整组列时，前置的学历、日期也要跟新条目走。
        const sameValue = prior.value === item.value;
        const newEntry = item.field === first
          ? !sameValue || entry.length > 1
          : prior === entry[0] && entry.some(other => other.field === first) && sameColumns(index);
        // 同名标识前只有日期等明细、后面只有学历等身份时，不能断定日期属于哪条。
        const uncertain = newEntry && sameValue && !entry.some(identifies) && fields.slice(index + 1).every(identifies);
        if (!newEntry || uncertain) {
          ambiguous ||= uncertain || !sameValue;
          entryLines.set(item.evidence, ambiguous || !!entryLines.get(item.evidence));
          continue;
        }
        flush();
      }
      if (!entryLines.has(item.evidence)) entryLines.set(item.evidence, ambiguous);
      entry.push(item);
    }
  }
  flush();
  for (const [key, regex] of contacts) {
    const candidates = new Map<string, string>();
    for (const line of contactLines) {
      for (const raw of line.match(regex) ?? []) {
        const value = key === "phone" ? raw.replace(/\D/g, "") : raw;
        if (!candidates.has(value)) candidates.set(value, line);
      }
    }
    if (candidates.size === 1) {
      const [[value, evidence]] = candidates;
      add(basic, basic.fields.find((f) => f.key === key)!, value, evidence);
    }
  }
  return suggestions;
}
export function missingGroups(data: ProfileData): string[] {
  return FIELD_GROUPS.filter((group) => {
    const value = data[group.key];
    return Array.isArray(value)
      ? !value.some((row) => Object.values(row).some((v) => v.trim()))
      : !Object.values(value ?? {}).some((v) => v.trim());
  }).map((group) => group.label);
}

export function shiftOverridesAfterRemoval(
  overrides: Fields,
  group: string,
  index: number,
): Fields {
  return Object.fromEntries(
    Object.entries(overrides).flatMap(([path, value]) => {
      const [owner, row, field] = path.split(".");
      if (owner !== group) return [[path, value]];
      const current = Number(row);
      return current === index
        ? []
        : [
            [
              `${owner}.${current > index ? current - 1 : current}.${field}`,
              value,
            ],
          ];
    }),
  );
}
