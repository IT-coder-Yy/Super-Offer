import test from "node:test";
import assert from "node:assert/strict";
import mammoth from "mammoth";
import { docx } from "./fixtures.mjs";
import { emptyProfile, type Application, type Snapshot } from "../src/types.ts";
import {
  FIELD_GROUPS,
  applySuggestions,
  materializeSelection,
  missingGroups,
  parseSuggestions,
  sameProfileData,
  shiftOverridesAfterRemoval,
  writeField,
} from "../src/profile-fields.ts";
import { filterApplications, stageCounts } from "../src/dashboard.ts";

test("分组手机号保留原文依据，同号重导入不重复，多个号码留待人工选择", () => {
  const original = "(+86) 138-0000-0000";
  const phone = (text: string, existing = emptyProfile()) =>
    parseSuggestions(text, existing).filter((item) => item.path === "basic.phone");
  const [suggestion] = phone(original + "\n138 0000 0000");
  assert.equal(suggestion.value, "13800000000");
  assert.equal(suggestion.evidence, original);
  const saved = applySuggestions(emptyProfile(), [suggestion]).saved;
  assert.deepEqual(phone("138 0000 0000", saved), []);
  assert.deepEqual(phone(original + "\n13700000000"), []);
  assert.deepEqual(phone("138-0000\n0000"), []);
});

test("字段覆盖、标签提取和多条经历；没有依据的姓名与经历不生成", () => {
  assert.deepEqual(
    FIELD_GROUPS.map((g) => g.key),
    [
      "basic",
      "intentions",
      "education",
      "experience",
      "projects",
      "campus",
      "awards",
      "languages",
      "computerSkills",
      "certificates",
      "family",
      "papers",
      "patents",
      "selfEvaluation",
      "hobbies",
      "portfolio",
      "competitions",
      "skills",
      "answers",
    ],
  );
  const text =
    "姓名：合成求职者\n手机：13800000000\n邮箱：sample@example.test\n教育经历\n学校：样本大学；专业：计算机；开始时间：2022-09；结束时间：2026-06\n\n学校：另一所大学；专业：软件工程\n工作与实习\n公司：样本公司；岗位：研发实习\n项目经历\n项目名称：合成项目；个人贡献：仅供测试\n技能\n技术技能：TypeScript\n证书\n证书：合成证书\n求职意向\n目标岗位：AI 开发\n自定义问答\n题目：为什么选择我们？；回答：合成回答";
  const suggestions = parseSuggestions(text);
  const result = applySuggestions(emptyProfile(), suggestions);
  assert.equal(result.saved.basic.name, "合成求职者");
  assert.equal(result.saved.education.length, 2);
  assert.equal(result.saved.education[1].school, "另一所大学");
  assert.equal(result.saved.experience[0].company, "样本公司");
  assert.equal(result.saved.answers[0].answer, "合成回答");
  assert.equal(result.saved.projects[0].contribution, "仅供测试");
  assert.equal(parseSuggestions("这是没有字段标签的自我介绍。").length, 0);
  assert.equal(
    parseSuggestions("联系 a@example.test 或 b@example.test").length,
    0,
  );
});

test("网申简历分开学历与学位、证书与成绩、申请人与家属，重导入不增行", () => {
  const text = [
    "基本信息", "姓名：申请人", "紧急联系人电话：13900000001",
    "教育经历", "学校：样本大学；学历：本科；学位：学士；成绩（GPA）：3.5",
    "工作经历", "公司：样本公司；职位：开发；证明人联系方式：13900000002",
    "项目经历", "项目名称：笔记；职位：维护者；本人职责：写测试",
    "在校经历", "经历类型：社团组织；职位：干事；工作内容：讲座",
    "外语能力", "外语语种：英语；证书名称：英语考试；成绩：550",
    "资格证书", "证书名称：职业资格证书；证书编号：ABC",
    "家庭情况", "姓名：成员甲；电话：13900000003；关系：其他", "姓名：成员乙；电话：13900000004",
    "论文期刊", "发表时间：2025-05；论文名称：合成论文",
    "专利", "专利名称：合成专利；发表时间：2026-02",
    "作品集", "作品名称：演示；描述：预览", "竞赛", "竞赛名称：联赛；详情内容：团队奖",
  ].join("\n");
  const data = applySuggestions(emptyProfile(), parseSuggestions(text)).saved;
  assert.deepEqual(data.basic, { name: "申请人", emergencyPhone: "13900000001" });
  assert.deepEqual(data.education[0], { school: "样本大学", degree: "本科", academicDegree: "学士", gpa: "3.5" });
  assert.equal(data.experience[0].title, "开发");
  assert.equal(data.projects[0].role, "维护者");
  assert.equal(data.campus[0].title, "干事");
  assert.equal(data.languages[0].score, "550");
  assert.equal(data.certificates[0].name, "职业资格证书");
  assert.deepEqual(data.family.map((member) => member.name), ["成员甲", "成员乙"]);
  assert.equal(data.papers[0].date, "2025-05");
  assert.equal(data.patents[0].date, "2026-02");
  assert.equal(data.portfolio[0].description, "预览");
  assert.equal(data.competitions[0].description, "团队奖");
  assert.deepEqual(parseSuggestions(text, data), []);
  assert.equal(parseSuggestions("家庭情况\n姓名：家人；电话：13900000000").some(s => s.path === "basic.phone"), false);
});

test("自我评价和兴趣爱好支持同行或独立标题，保留分号，家人电话不作为本人联系方式", () => {
  const text = "父亲电话：13900000000\n项目经历\n项目名称：笔记\n自我评价：喜欢动手；重视验证。\n做事仔细。\n兴趣爱好\n读书；长跑";
  const items = parseSuggestions(text);
  assert.deepEqual(items.map(item => [item.path, item.value]), [
    ["projects.0.name", "笔记"], ["selfEvaluation.text", "喜欢动手；重视验证。\n做事仔细。"], ["hobbies.text", "读书；长跑"],
  ]);
  assert.deepEqual(parseSuggestions(text, applySuggestions(emptyProfile(), items).saved), []);
  const contacts = parseSuggestions("证件号码：13900000000\n紧急联系人\n姓名：家人\n电话：13800000001\n基本信息\n姓名：本人");
  assert.deepEqual(contacts.map(x => [x.path, x.value]), [["basic.documentNumber", "13900000000"], ["basic.name", "本人"]]);
  assert.deepEqual(parseSuggestions("证件号码：13900000000").map(x => x.path), ["basic.documentNumber"]);
  assert.equal(parseSuggestions("sample@qq.com")[0].value, "sample@qq.com");
});

test("日期冲突仅本次使用、待确认、保留与保存相互独立", () => {
  let original = writeField(emptyProfile(), "education.0.school", "样本大学");
  original = writeField(original, "education.0.startDate", "2021-09");
  original = writeField(original, "education.0.endDate", "2025-06");
  const suggestions = parseSuggestions(
    "教育经历\n学校：样本大学；开始时间：2022-09；结束时间：2026-06；专业：计算机",
    original,
  );
  assert.equal(
    suggestions.find((s) => s.path.endsWith("startDate"))?.choice,
    "pending",
  );
  suggestions.find((s) => s.path.endsWith("startDate"))!.choice = "once";
  const result = applySuggestions(original, suggestions);
  assert.equal(result.saved.education[0].startDate, "2021-09");
  assert.equal(result.saved.education[0].major, "计算机");
  assert.equal(result.pending.length, 1);
  assert.equal(
    materializeSelection(result.saved, result.once).education[0].startDate,
    "2022-09",
  );
  result.pending[0].choice = "keep";
  assert.equal(
    applySuggestions(result.saved, result.pending).saved.education[0].endDate,
    "2025-06",
  );
  result.pending[0].choice = "save";
  assert.equal(
    applySuggestions(result.saved, result.pending).saved.education[0].endDate,
    "2026-06",
  );
  assert.equal(original.education[0].major, undefined);
});

test("同校本科和硕士按完整经历匹配，修改结束时间不覆盖本科", () => {
  const original = emptyProfile();
  original.education = [
    { school: "同一大学", degree: "本科", startDate: "2018-09", endDate: "2022-06" },
    { school: "同一大学", degree: "硕士", startDate: "2022-09", endDate: "2025-06" },
  ];
  const suggestions = parseSuggestions(
    "教育经历\n学校：同一大学；学历：本科；开始时间：2018-09；结束时间：2022-06\n学校：同一大学\n学历：硕士\n开始时间：2022-09\n结束时间：2026-06",
    original,
  );
  assert.deepEqual(suggestions.map((s) => s.path), ["education.1.endDate"]);
  const result = applySuggestions(original, suggestions.map((s) => ({ ...s, choice: "save" })));
  assert.deepEqual(result.saved.education[0], original.education[0]);
  assert.equal(result.saved.education[1].endDate, "2026-06");
});

test("单个同名候选也核对身份，新增硕士不会覆盖原本科", () => {
  const original = emptyProfile();
  original.education = [
    { school: "同一大学", degree: "本科", startDate: "2018-09", endDate: "2022-06" },
  ];
  const bachelor = "学校：同一大学；学历：本科；开始时间：2018-09；结束时间：2022-06";
  const master = "学校：同一大学；学历：硕士；开始时间：2022-09；结束时间：2026-06";
  for (const entries of [[bachelor, master], [master, bachelor], [master]]) {
    const ambiguous: string[] = [];
    const suggestions = parseSuggestions(
      ["教育经历", ...entries].join("\n"), original,
      (entry) => ambiguous.push(entry),
    );
    const after = applySuggestions(original, suggestions.map((s) => ({ ...s, choice: "save" }))).saved;
    assert.deepEqual(after.education[0], original.education[0]);
    assert.equal(after.education.length, 2);
    assert.equal(after.education[1].degree, "硕士");
    assert.equal(after.education[1].endDate, "2026-06");
    assert.deepEqual(ambiguous, []);
  }
});

test("本次导入已匹配的条目不再复用，即使首次匹配没有字段变更", () => {
  const original = emptyProfile();
  original.experience = [
    { company: "样本公司", title: "研发实习", startDate: "2023-01", endDate: "2023-06" },
  ];
  const suggestions = parseSuggestions(
    "工作经历\n公司：样本公司；岗位：研发实习；开始时间：2023-01；结束时间：2023-06\n公司：样本公司；岗位：研发实习；开始时间：2024-01；结束时间：2024-06",
    original,
  );
  const after = applySuggestions(original, suggestions.map((s) => ({ ...s, choice: "save" }))).saved;
  assert.deepEqual(after.experience[0], original.experience[0]);
  assert.equal(after.experience.length, 2);
  assert.equal(after.experience[1].startDate, "2024-01");
});

test("DOCX 同排字段与分行结果一致，保留每项的原文，重导入不重复", async () => {
  const lines = [
    "姓名：样本丙    邮箱：joined@example.invalid",
    "教育背景",
    "学校：示例大学    专业：软件工程    学历：本科",
  ];
  const { value: text } = await mammoth.extractRawText({ buffer: docx(lines) });
  const items = parseSuggestions(text);
  const { saved } = applySuggestions(emptyProfile(), items);
  assert.deepEqual(saved.basic, { name: "样本丙", email: "joined@example.invalid" });
  assert.deepEqual(saved.education, [{ school: "示例大学", major: "软件工程", degree: "本科" }]);
  assert.deepEqual(items.map(s => s.evidence), [lines[0], lines[0], lines[2], lines[2], lines[2]]);
  assert.deepEqual(parseSuggestions(text, saved), []);
  const separate = parseSuggestions(text.replaceAll("    ", "\n"));
  assert.deepEqual(applySuggestions(emptyProfile(), separate).saved, saved);
});

test("同排识别当前分组的别名，保留英文空格、网址和自由文本", () => {
  const description = "界面展示 项目名称：示例值    说明：保留原文";
  const website = "https://example.email:8080/path?name:Alice";
  const text = [
    "姓名: Ada Lovelace\t电子邮箱: ada@example.invalid", "个人主页：" + website,
    "教育经历", "院校：University of New York　专业名称：Software Engineering    成绩 / GPA：3.5",
    "项目经历", "项目名称：Demo    项目链接： https://example.invalid:8080",
    "项目介绍：" + description + "    项目角色：开发",
  ].join("\n");
  const { saved } = applySuggestions(emptyProfile(), parseSuggestions(text));
  assert.deepEqual(saved.basic, { name: "Ada Lovelace", email: "ada@example.invalid", website });
  assert.deepEqual(saved.education, [{ school: "University of New York", major: "Software Engineering", gpa: "3.5" }]);
  assert.deepEqual(saved.projects, [{ name: "Demo", url: "https://example.invalid:8080", description, role: "开发" }]);
});

test("同排标签或联系人归属不清时提示核对原文，不串入本人或上一所学校", () => {
  for (const text of [
    "姓名：样本丙邮箱：joined@example.invalid", "姓名：样本丙    备用邮箱：joined@example.invalid",
    "个人主页：https://example.invalid邮箱：joined@example.invalid", "姓名：样本丙    邮箱(常用)：joined@example.invalid",
    "个人主页：https://example.invalid:8080/电子邮箱:joined@example.invalid",
    "姓名：申请人    父亲 电话：13900000000", "姓名：申请人｜母亲｜手机：13900000000",
    "姓名：申请人    哥哥 电话：13900000000",
    "父亲姓名：样本甲    电话：13900000000", "紧急联系人姓名：样本乙    电话：13900000000",
    "邮箱：first@example.invalid    电子邮箱：second@example.invalid",
  ]) {
    const warnings: string[] = [];
    assert.deepEqual(parseSuggestions(text, emptyProfile(), line => warnings.push(line)), []);
    assert.deepEqual(warnings, [text]);
  }
  const line = "学校：乙大学专业：软件工程    学位：硕士";
  const warnings: string[] = [];
  const items = parseSuggestions("教育背景\n学校：甲大学\n" + line, emptyProfile(), s => warnings.push(s));
  assert.deepEqual(warnings, [line]);
  assert.deepEqual(applySuggestions(emptyProfile(), items).saved.education, [{ school: "甲大学" }]);
});

test("编号标签不混入姓名和学校，保留原文供核对", () => {
  for (const [a, b] of [["1", "2"], ["１", "２"], ["①", "②"], [" 1", " 2"]]) {
    const person = `姓名：甲    邮箱${a}：a@example.invalid    邮箱${b}：b@example.invalid`;
    const school = `学校：甲大学    专业${a}：软件工程    学历：本科`;
    const warnings: string[] = [];
    const items = parseSuggestions(person + "\n教育经历\n" + school, undefined, s => warnings.push(s));
    assert.deepEqual(items, []);
    assert.deepEqual(warnings, [person, school]);
  }
});

test("联系人行不提供本人性别或联系方式，下一行的本人信息仍可预填", () => {
  for (const gap of [" ", "    ", "\t", "　", "｜", "；"]) {
    const line = ["紧急联系人姓名：甲", "性别：女", "手机：13800000000", "邮箱：family@example.invalid"].join(gap);
    const warnings: string[] = [];
    const text = line + "\n手机：13900000000    email：self@example.invalid";
    const items = parseSuggestions(text, emptyProfile(), s => warnings.push(s));
    assert.deepEqual(warnings, [line]);
    assert.deepEqual(applySuggestions(emptyProfile(), items).saved.basic, { phone: "13900000000", email: "self@example.invalid" });
  }
  const explicit = parseSuggestions("姓名：本人    手机：13900000000｜紧急联系人姓名：甲    紧急联系人电话：13800000000");
  assert.deepEqual(explicit.map(s => s.value), ["本人", "13900000000", "甲", "13800000000"]);
});

test("亲属关系前后换序只核对本行，带值的家属行不会吞掉下行本人资料", () => {
  const person = "姓名：王甲    手机：13800000000    邮箱：family@example.invalid";
  const own = "姓名：本人；手机：13900000000；邮箱：self@example.invalid";
  for (const line of [
    ...[" ", "    ", "；", "｜"].flatMap(gap => [
      person + gap + "与本人关系：父亲", "关系：其他" + gap + person,
    ]),
    person + "｜与本人关系：父亲｜紧急联系人姓名：甲",
    "家庭情况：甲｜电话：13800000000", "家庭成员：父亲    电话：13800000000", "哥哥：甲    电话：13800000000",
  ]) {
    const warnings: string[] = [];
    const items = parseSuggestions(line + "\n" + own, emptyProfile(), s => warnings.push(s));
    assert.deepEqual(warnings, [line]);
    assert.deepEqual(applySuggestions(emptyProfile(), items).saved.basic,
      { name: "本人", phone: "13900000000", email: "self@example.invalid" });
  }
});

test("联系人分行列明细时，姓名、电话和裸邮箱都不能成为本人的候选", () => {
  const own = "姓名：小李    手机：13900000000    邮箱：me@example.invalid";
  for (const contact of [
    "紧急联系人：父亲\n姓名：王甲\n电话：13800000000",
    "紧急联系人：王甲（父亲）\n手机：13800000000    邮箱：father@example.invalid",
    "推荐人：王甲\n13800000000 father@example.invalid",
  ]) {
    assert.deepEqual(parseSuggestions(contact), []);
    const text = contact + "\n\n个人信息\n" + own;
    const items = parseSuggestions(text);
    assert.deepEqual(items.map(s => s.evidence), [own, own, own]);
    assert.deepEqual(parseSuggestions(text, applySuggestions(emptyProfile(), items).saved), []);
  }
  const split = "紧急联系人：甲    手机：13800000000\n邮箱：father@example.invalid\n基本信息\n" + own;
  assert.deepEqual(parseSuggestions(split).map(s => s.evidence), [own, own, own]);
  const complete = "紧急联系人：王甲（父亲）    固定电话：010-12345678\n" + own;
  assert.deepEqual(parseSuggestions(complete).map(s => s.evidence), [own, own, own]);
});

test("同排不同邮箱跨分隔符也需核对，相同邮箱可去重", () => {
  for (const gap of ["；", ";", "|", "｜", "    "]) {
    const line = "姓名：甲    邮箱：a@example.invalid" + gap + "电子邮箱：b@example.invalid";
    const warnings: string[] = [];
    const items = parseSuggestions(line, emptyProfile(), s => warnings.push(s));
    const { saved } = applySuggestions(emptyProfile(), items);
    assert.deepEqual(saved.basic, { name: "甲" });
    assert.deepEqual(warnings, [line]);
    assert.deepEqual(parseSuggestions(line, saved), []);
    assert.equal(parseSuggestions(line.replace("b@", "a@")).filter(s => s.path === "basic.email").length, 1);
  }
});

test("论文标题的冒号不切断同校硕士经历，课程与绩点分别保存", () => {
  const bachelor = { school: "甲大学", degree: "本科" };
  for (const [thesis, label] of [
    ["AI: The Next Wave", "绩点"], ["生成式人工智能：机遇与挑战", "绩点"],
    ["AI:   The   Next   Wave", "成绩   /   GPA"],
    ["论“专业：软件工程”字段的识别方法", "成绩"], ["论「学校：甲｜学历：本科」的解析", "GPA"],
    ["论『表单示例 学校：乙大学 学历：硕士』的提取", "GPA"],
    ["论'表单示例 学校：乙大学 学历：硕士'的提取", "成绩"],
    ["论『表单示例\n学校：乙大学｜学历：硕士』的提取", "成绩"],
    ["专业教育改革：未来方向", "成绩"], ["《专业：软件工程》的研究", "绩点"],
  ]) {
    const text = `教育经历\n学校：甲大学\n开始时间：2022-09\n毕业论文：${thesis}\n学历：硕士\n相关课程：数据结构 ${label}：3.8`;
    const initial = { ...emptyProfile(), education: [bachelor] };
    const items = parseSuggestions(text, initial, s => assert.fail(s));
    const { saved } = applySuggestions(initial, items);
    assert.deepEqual(saved.education, [
      bachelor, { school: "甲大学", degree: "硕士", startDate: "2022-09", thesis, courses: "数据结构", gpa: "3.8" },
    ]);
    assert.deepEqual(parseSuggestions(text, saved), []);
  }
});

test("论文副标题不影响专业和日期冲突，期刊论文也保留标题与日期", () => {
  const original = { school: "甲大学", degree: "本科", startDate: "2019-09" };
  const initial = { ...emptyProfile(), education: [original] };
  const thesis = "学历教育改革：未来方向";
  const text = [
    "姓名：O'Brien    邮箱：me@example.invalid    现居城市：St John's",
    "教育经历", "学校：甲大学", "学历：本科", "专业：计算机", "入学时间：2020-09", "毕业论文：" + thesis,
    "论文期刊", "论文名称：AI: The Next Wave    发表时间：2026-01",
    "论文名称：NLP at SemEval '23    发表时间：2023-09", "论文名称：AI at SemEval '24    发表时间：2024-09",
  ].join("\n");
  const items = parseSuggestions(text, initial, s => assert.fail(s));
  const { saved, pending } = applySuggestions(initial, items);
  assert.deepEqual(saved.basic, { name: "O'Brien", email: "me@example.invalid", city: "St John's" });
  assert.deepEqual(saved.education, [{ ...original, major: "计算机", thesis }]);
  assert.deepEqual(saved.papers, [
    { name: "AI: The Next Wave", date: "2026-01" },
    { name: "NLP at SemEval '23", date: "2023-09" }, { name: "AI at SemEval '24", date: "2024-09" },
  ]);
  assert.deepEqual(pending.map(s => [s.path, s.value]), [["education.0.startDate", "2020-09"]]);
  assert.deepEqual(parseSuggestions(text, saved), pending);
});

test("学历粘连时整条经历留待核对，前后的日期都不写入同校本科", () => {
  const initial = { ...emptyProfile(), education: [{ school: "甲大学", degree: "本科" }] };
  for (const entry of [
    "学校：甲大学\n开始时间：2022-09\n学历：硕士学位：工学硕士",
    "学历：硕士学位：工学硕士\n学校：甲大学\n开始时间：2022-09",
  ]) {
    const warnings: string[] = [];
    const items = parseSuggestions("教育经历\n" + entry + "\n学校：乙大学", initial, s => warnings.push(s));
    assert.deepEqual(warnings, [entry]);
    assert.deepEqual(applySuggestions(initial, items).saved.education, [...initial.education, { school: "乙大学" }]);
  }
});

test("论文后的疑似学历和课程粘连的学历均须核对，不能给同校本科补日期", () => {
  const initial = { ...emptyProfile(), education: [{ school: "甲大学", degree: "本科" }] };
  for (const gap of [" ", "    ", "　", "\t", "｜", "\n"]) {
    for (const label of ["学历层次", "学历层级", "学位层级", "学历（学位）", "学 历", "学历（全日制）", "最高学历"]) {
      const entry = ["学校：甲大学", "开始时间：2022-09", "毕业论文：智能家居", label + "：硕士"].join(gap);
      const warnings: string[] = [];
      assert.deepEqual(parseSuggestions("教育经历\n" + entry, initial, s => warnings.push(s)), []);
      assert.deepEqual(warnings, [entry]);
    }
  }
  for (const tail of [
    "相关课程：算法学历：硕士", "相关课程：算法    学 历 层 次：硕士",
    "所属学校：乙大学\n学历：硕士", "相关课程：算法    学历层次：硕士    开始时间：1980-05",
  ]) {
    const entry = "学校：甲大学\n开始时间：2022-09\n" + tail;
    const warnings: string[] = [];
    assert.deepEqual(parseSuggestions("教育经历\n" + entry, initial, s => warnings.push(s)), []);
    assert.deepEqual(warnings, [entry]);
  }
});

test("项目正文中的字段示例不生成额外项目或成果", () => {
  for (const description of [
    "示例为「    项目名称：虚构示例    」", "在示例中展示 项目成果：待填",
    "示例为“    项目角色：虚构角色    ”", "在示例中展示    项目成果：待填",
    "记录样例    个人贡献：虚构内容", "在示例中展示    项目角色：访客", "给出字段，例如：    项目角色：访客",
  ]) {
    const items = parseSuggestions("项目经历\n项目名称：Demo\n项目介绍：" + description);
    assert.deepEqual(applySuggestions(emptyProfile(), items).saved.projects, [{ name: "Demo", description }]);
  }
});

test("正文举例不另建项目，示例结束后的贡献仍归原项目", () => {
  for (const description of ["以 项目名称：支付平台 为例", "以 项目名称：以太坊钱包 为例"]) {
    const text = "项目经历\n项目名称：报表平台\n项目介绍：" + description + "    个人贡献：开发导出模块";
    const items = parseSuggestions(text, undefined, s => assert.fail(s));
    assert.deepEqual(applySuggestions(emptyProfile(), items).saved.projects,
      [{ name: "报表平台", description, contribution: "开发导出模块" }]);
  }
  for (const gap of ["    ", "｜", "\n"]) {
    const line = "项目介绍：开发表单，示例如下：" + gap + "项目名称：购物车";
    const warnings: string[] = [];
    const entry = "项目名称：Demo\n" + line;
    assert.deepEqual(parseSuggestions("项目经历\n" + entry, undefined, s => warnings.push(s)), []);
    assert.deepEqual(warnings, [entry]);
  }
});

test("明确分栏的长字段仍能拆分，课程里提到学校不会新建经历", () => {
  const text = [
    "项目经历", "项目名称：预约服务", "项目介绍：支持预约    个人贡献：并发控制    项目成果：交付",
    "工作经历", "公司：甲公司", "工作内容：开发\t工作成果：上线",
    "教育经历", "学校：甲大学", "相关课程：表单设计 学校：示例值",
  ].join("\n");
  const { saved } = applySuggestions(emptyProfile(), parseSuggestions(text));
  assert.deepEqual(saved.projects, [{ name: "预约服务", description: "支持预约", contribution: "并发控制", results: "交付" }]);
  assert.deepEqual(saved.experience, [{ company: "甲公司", responsibilities: "开发", achievements: "上线" }]);
  assert.deepEqual(saved.education, [{ school: "甲大学", courses: "表单设计 学校：示例值" }]);
});

test("课程和项目介绍后的下一条经历独立匹配，日期和贡献不串到前一条", () => {
  const initial = { ...emptyProfile(), education: [{ school: "甲大学", degree: "本科" }, { school: "乙大学", degree: "硕士" }] };
  for (const gap of [" ", "    ", "\t", "　", "；", "｜"]) {
    const text = [
      "教育经历", "学校：甲大学    相关课程：算法" + gap + "学校：乙大学    学历：硕士",
      "项目经历", "项目名称：订票系统    项目介绍：购票" + gap + "项目名称：支付系统    个人贡献：账务核对",
    ].join("\n");
    const { saved } = applySuggestions(emptyProfile(), parseSuggestions(text, undefined, s => assert.fail(s)));
    assert.deepEqual(saved.education, [{ school: "甲大学", courses: "算法" }, { school: "乙大学", degree: "硕士" }]);
    assert.deepEqual(saved.projects, [{ name: "订票系统", description: "购票" }, { name: "支付系统", contribution: "账务核对" }]);
    assert.deepEqual(parseSuggestions(text, saved), []);
    const dates = "教育经历\n学校：甲大学\n相关课程：高数" + gap + "学校：乙大学    开始时间：2022-09";
    const items = parseSuggestions(dates, initial, s => assert.fail(s));
    assert.deepEqual(applySuggestions(initial, items).saved.education, [
      { ...initial.education[0], courses: "高数" }, { ...initial.education[1], startDate: "2022-09" },
    ]);
    const leading = "教育经历\n学校：甲大学\n相关课程：算法    开始时间：2022-09" + gap + "学校：乙大学";
    assert.deepEqual(applySuggestions(initial, parseSuggestions(leading, initial, s => assert.fail(s))).saved.education,
      [initial.education[0], { ...initial.education[1], courses: "算法", startDate: "2022-09" }]);
  }
});

test("保留课程里的字段示例，正文中讨论示例不影响后续真实分栏", () => {
  for (const gap of [" ", "   "]) {
    const courses = ["表单设计", "学校：示例值", "专业：示例值"].join(gap);
    const items = parseSuggestions("教育经历\n学校：甲大学\n相关课程：" + courses);
    assert.deepEqual(applySuggestions(emptyProfile(), items).saved.education, [{ school: "甲大学", courses }]);
  }
  for (const description of [
    "支持多种导出格式，例如 PDF 和 Excel", "提供 API 示例", "收集日志样例", "在示例中测试了导出功能",
  ]) {
    const text = "项目经历\n项目名称：报表平台\n项目介绍：" + description + "    个人贡献：开发导出模块    项目成果：耗时减半";
    const items = parseSuggestions(text, undefined, s => assert.fail(s));
    assert.deepEqual(applySuggestions(emptyProfile(), items).saved.projects,
      [{ name: "报表平台", description, contribution: "开发导出模块", results: "耗时减半" }]);
  }
});

test("重复别名在同一经历内去重，收齐学历再匹配旧档案", () => {
  const bachelor = { school: "甲大学", degree: "本科" };
  const initial = { ...emptyProfile(), education: [bachelor] };
  for (const gap of ["    ", "｜", "；", "\n"]) {
    const entry = ["学校：甲大学", "入学时间：2022-09", "开始时间：2022-09", "成绩：3.5", "绩点：3.5", "学历：硕士"].join(gap);
    const text = "教育经历\n" + entry;
    const items = parseSuggestions(text, initial, s => assert.fail(s));
    const { saved } = applySuggestions(initial, items);
    assert.deepEqual(saved.education, [bachelor, { school: "甲大学", degree: "硕士", startDate: "2022-09", gpa: "3.5" }]);
    assert.deepEqual(parseSuggestions(text, saved), []);
    const conflict = entry.replace("开始时间：2022-09", "开始时间：2023-09");
    const warnings: string[] = [];
    assert.deepEqual(parseSuggestions("教育经历\n" + conflict, initial, s => warnings.push(s)), []);
    assert.deepEqual(warnings, [conflict]);
  }
  for (const line of [
    "学校：甲大学    入学时间：2022-09｜学校：乙大学    开始时间：2022-09",
    "入学时间：2022-09    学校：甲大学｜开始时间：2022-09    学校：乙大学",
  ]) {
    const items = parseSuggestions("教育经历\n" + line, undefined, s => assert.fail(s));
    assert.deepEqual(applySuggestions(emptyProfile(), items).saved.education,
      [{ school: "甲大学", startDate: "2022-09" }, { school: "乙大学", startDate: "2022-09" }]);
  }
  for (const entry of [
    "学校：甲大学    入学时间：2022-09｜院校：甲大学    学历：硕士",
    "学校：甲大学\n入学时间：2022-09\n开始时间：2022-09\n学历：硕士    学校：乙大学    学历：博士",
  ]) {
    const warnings: string[] = [];
    assert.deepEqual(parseSuggestions("教育经历\n" + entry, initial, s => warnings.push(s)), []);
    assert.deepEqual(warnings, [entry]);
  }
});

test("同名学校两段经历独立，前置的学历和日期不跨条目", () => {
  const school = { school: "甲大学" };
  const bachelor = { ...school, degree: "本科" };
  const master = { ...school, degree: "硕士", startDate: "2022-09" };
  for (const [line, first] of [
    ["学历：本科    学校：甲大学    入学时间：2018-09｜学历：硕士    学校：甲大学    入学时间：2022-09", { startDate: "2018-09" }],
    ["学校：甲大学    结束时间：2022-06\n学校：甲大学    入学时间：2022-09    学历：硕士", { endDate: "2022-06" }],
  ] as const) {
    const text = "教育经历\n" + line;
    const initial = { ...emptyProfile(), education: [bachelor] };
    const items = parseSuggestions(text, initial, s => assert.fail(s));
    const { saved } = applySuggestions(initial, items);
    assert.deepEqual(saved.education, [{ ...bachelor, ...first }, master]);
    assert.deepEqual(parseSuggestions(text, saved, s => assert.fail(s)), []);
  }
  for (const existing of [bachelor, { ...school, academicDegree: "学士" }]) {
    const initial = { ...emptyProfile(), education: [existing] };
    const text = "教育经历\n学校：甲大学    入学时间：2022-09｜开始时间：2022-09    学位：硕士";
    const items = parseSuggestions(text, initial, s => assert.fail(s));
    const { saved } = applySuggestions(initial, items);
    assert.deepEqual(saved.education, [existing, { ...school, startDate: "2022-09", academicDegree: "硕士" }]);
    assert.deepEqual(parseSuggestions(text, saved, s => assert.fail(s)), []);
  }
});

test("真实 DOCX 分段提取的空行不拆散经历，学校与章节仍划分条目", async () => {
  const { value: text } = await mammoth.extractRawText({ buffer: docx([
    "教育经历", "学校：样本大学", "学历：硕士", "开始时间：2026-09", "结束时间：2029-06",
    "学校：另一所大学", "学历：博士", "开始时间：2029-09", "结束时间：2033-06",
    "工作经历", "公司：样本公司", "岗位：研发实习",
  ]) });
  assert.match(text, /学校：样本大学\n\n学历：硕士/);
  const ambiguous: string[] = [];
  const suggestions = parseSuggestions(text, emptyProfile(), (entry) => ambiguous.push(entry));
  const after = applySuggestions(emptyProfile(), suggestions).saved;
  assert.deepEqual(after.education, [
    { school: "样本大学", degree: "硕士", startDate: "2026-09", endDate: "2029-06" },
    { school: "另一所大学", degree: "博士", startDate: "2029-09", endDate: "2033-06" },
  ]);
  assert.deepEqual(after.experience, [{ company: "样本公司", title: "研发实习" }]);
  assert.deepEqual(ambiguous, []);
});

test("缺少学校的后续经历提示缺项，不把新字段拼入前条", async () => {
  const bachelor = {
    school: "样本大学", degree: "本科", startDate: "2018-09", endDate: "2022-06",
  };
  for (const paragraph of [
    "学历：硕士；开始时间：2022-09；结束时间：2026-06；专业：计算机",
    "专业：计算机；学历：硕士；开始时间：2022-09；结束时间：2026-06",
    "专业：计算机；学校：；学历：硕士；开始时间：2022-09；结束时间：2026-06",
    "学校：\n专业：计算机\n学历：硕士\n开始时间：2022-09\n结束时间：2026-06",
  ]) {
    const { value: text } = await mammoth.extractRawText({ buffer: docx([
      "教育经历", "学校：样本大学；学历：本科；开始时间：2018-09；结束时间：2022-06",
      ...paragraph.split("\n"),
    ]) });
    for (const existing of [emptyProfile(), { ...emptyProfile(), education: [bachelor] }]) {
      const ambiguous: string[] = [];
      const suggestions = parseSuggestions(text, existing, (entry) => ambiguous.push(entry));
      const after = applySuggestions(existing, suggestions.map((s) => ({ ...s, choice: "save" }))).saved;
      assert.deepEqual(after.education, [bachelor]);
      assert.deepEqual(ambiguous, ["教育经历：缺少学校"]);
      assert.ok(!suggestions.some((s) => s.path.endsWith(".major")));
    }
  }
});

test("学历前置的真实 DOCX 正确新增，再次导入不新增第三条", async () => {
  for (const prefix of ["", "专业：计算机；"]) {
    const { value: text } = await mammoth.extractRawText({ buffer: docx([
      "教育经历", "学历：本科；学校：甲大学", `${prefix}学历：硕士；学校：乙大学`,
    ]) });
    const expected = [
      { degree: "本科", school: "甲大学" },
      { degree: "硕士", school: "乙大学", ...(prefix ? { major: "计算机" } : {}) },
    ];
    for (const existing of [emptyProfile(), { ...emptyProfile(), education: expected }]) {
      const ambiguous: string[] = [];
      const suggestions = parseSuggestions(text, existing, (entry) => ambiguous.push(entry));
      const after = applySuggestions(existing, suggestions).saved;
      assert.deepEqual(after.education, expected);
      assert.deepEqual(ambiguous, []);
      if (existing.education.length) assert.deepEqual(suggestions, []);
    }
  }
});

test("经历字段顺序、单段及逐字段分段、新增及重导入组合保持归属", () => {
  function orders(values: string[]): string[][] {
    return values.length ? values.flatMap((value, index) =>
      orders(values.filter((_, i) => i !== index)).map((tail) => [value, ...tail]),
    ) : [[]];
  }
  let checked = 0;
  for (const secondSchool of ["甲大学", "乙大学"]) {
    const expected = [
      { school: "甲大学", degree: "本科", startDate: "2018-09", endDate: "2022-06" },
      { school: secondSchool, degree: "硕士", startDate: "2022-09", endDate: "2026-06" },
    ];
    const first = orders(["学校：甲大学", "学历：本科", "开始时间：2018-09", "结束时间：2022-06"]);
    const second = orders([`学校：${secondSchool}`, "学历：硕士", "开始时间：2022-09", "结束时间：2026-06"]);
    for (const a of first) for (const b of second) for (const separator of ["；", "\n\n"]) {
      const text = ["教育经历", a.join(separator), b.join(separator)].join("\n\n");
      for (const existing of [emptyProfile(), { ...emptyProfile(), education: expected }]) {
        const ambiguous: string[] = [];
        const suggestions = parseSuggestions(text, existing, (entry) => ambiguous.push(entry));
        const after = applySuggestions(existing, suggestions.map((s) => ({ ...s, choice: "save" }))).saved;
        assert.deepEqual(after.education, expected, text);
        assert.deepEqual(ambiguous, [], text);
        if (existing.education.length) assert.deepEqual(suggestions, [], text);
        checked++;
      }
    }
  }
  assert.equal(checked, 4608);
});

test("工作与项目经历先检查整行边界，缺标识的后条不会污染前条", () => {
  for (const { text, group, expected, warning } of [
    {
      text: "工作经历\n公司：样本公司；岗位：前端\n成果：后端成果；岗位：后端",
      group: "experience" as const,
      expected: [{ company: "样本公司", title: "前端" }],
      warning: "工作经历：缺少公司",
    },
    {
      text: "项目经历\n项目名称：项目一；项目角色：开发\n项目介绍：另一项目；项目角色：负责人",
      group: "projects" as const,
      expected: [{ name: "项目一", role: "开发" }],
      warning: "项目经历：缺少项目名称",
    },
  ]) {
    const ambiguous: string[] = [];
    const suggestions = parseSuggestions(text, emptyProfile(), (entry) => ambiguous.push(entry));
    assert.deepEqual(applySuggestions(emptyProfile(), suggestions).saved[group], expected);
    assert.deepEqual(ambiguous, [warning]);
  }
});

test("同公司不同岗位、同名项目按经历身份匹配", () => {
  const original = emptyProfile();
  original.experience = [
    { company: "样本公司", title: "前端", startDate: "2023-01", endDate: "2023-06" },
    { company: "样本公司", title: "后端", startDate: "2024-01", endDate: "2024-06" },
  ];
  original.projects = [
    { name: "项目", role: "开发", startDate: "2023-01", description: "第一期" },
    { name: "项目", role: "负责人", startDate: "2024-01", description: "第二期" },
  ];
  const suggestions = parseSuggestions(
    "工作经历\n公司：样本公司；岗位：后端；开始时间：2024-01；结束时间：2024-08\n项目经历\n项目名称：项目；项目角色：负责人；开始时间：2024-01；项目介绍：第二期更新",
    original,
  );
  assert.deepEqual(suggestions.map((s) => s.path), ["experience.1.endDate", "projects.1.description"]);
});

test("经历归属不唯一时明确提示，不生成指向首条的建议", () => {
  const original = emptyProfile();
  original.education = [
    { school: "同一大学", degree: "本科", startDate: "2018-09" },
    { school: "同一大学", degree: "硕士", startDate: "2022-09" },
  ];
  for (const details of ["结束时间：2026-06", "学历：博士；开始时间：2025-09"]) {
    const ambiguous: string[] = [];
    const suggestions = parseSuggestions(`教育经历\n学校：同一大学；${details}\n基本信息\n姓名：合成求职者`, original, (entry) => ambiguous.push(entry));
    assert.deepEqual(ambiguous, ["教育经历：同一大学"]);
    assert.deepEqual(suggestions.map((s) => s.path), ["basic.name"]);
    assert.deepEqual(applySuggestions(original, suggestions).saved.education, original.education);
  }
});

test("连续导入时新选择替换同字段临时值，保留其他字段和待确认选择", () => {
  const data = writeField(emptyProfile(), "basic.phone", "13800000000");
  const overrides = { "basic.phone": "13900000000", "basic.email": "once@example.test" };
  const suggestion = parseSuggestions("手机：13700000000", data)[0];
  for (const choice of ["save", "keep", "once", "pending"] as const) {
    const result = applySuggestions(data, [{ ...suggestion, choice }], overrides);
    const preview = materializeSelection(result.saved, result.once);
    assert.equal(preview.basic.phone, { save: "13700000000", keep: "13800000000", once: "13700000000", pending: "13900000000" }[choice]);
    assert.equal(preview.basic.email, "once@example.test");
    assert.equal(result.pending.length, choice === "pending" ? 1 : 0);
    assert.equal(result.saved.basic.phone, choice === "save" ? "13700000000" : "13800000000");
  }
  assert.equal(overrides["basic.phone"], "13900000000");
});

test("缺项可以编辑，非法映射路径拒绝且不能修改原对象", () => {
  const empty = emptyProfile();
  assert.equal(missingGroups(empty).length, FIELD_GROUPS.length);
  assert.throws(() => writeField(empty, "__proto__.polluted", "yes"));
  assert.throws(() => writeField(empty, "education.999.school", "bad"));
  const edited = writeField(empty, "answers.0.answer", "仅有回答仍可暂存");
  assert.equal(empty.answers.length, 0);
  assert.equal(edited.answers[0].answer, "仅有回答仍可暂存");
});

test("Rust 字段排序不会误报保存后的档案仍有修改", () => {
  const draft = emptyProfile();
  draft.basic = { phone: "13800000000", name: "样本" };
  const saved = structuredClone(draft);
  saved.basic = { name: "样本", phone: "13800000000" };
  assert.ok(sameProfileData(draft, saved));
  saved.basic.phone = "13900000000";
  assert.ok(!sameProfileData(draft, saved));
});

test("删除经历条目后，仅本次值跟随原条目而不串到另一段经历", () => {
  const overrides = {
    "education.0.startDate": "2021-09",
    "education.1.startDate": "2025-09",
    "basic.phone": "13800000000",
  };
  assert.deepEqual(shiftOverridesAfterRemoval(overrides, "education", 0), {
    "education.0.startDate": "2025-09",
    "basic.phone": "13800000000",
  });
  assert.equal(overrides["education.0.startDate"], "2021-09");
});

test("看板按同一范围筛选；提交事实与阶段独立", () => {
  const a = {
    id: "a",
    jobSnapshotId: "j",
    stage: "interview",
    createdAt: "2026-11-11T01:00:00Z",
    confirmedSubmittedAt: null,
  } as Application;
  const b = {
    ...a,
    id: "b",
    stage: "closed",
    confirmedSubmittedAt: "2026-11-12T01:00:00Z",
  } as Application;
  const state = {
    applications: [a, b],
    jobs: [
      {
        id: "j",
        data: {
          company: "样本公司",
          title: "AI 开发",
          channel: "官网",
          batch: "秋招",
        },
      },
    ],
  } as Snapshot;
  const scope = filterApplications(state, {
    query: "秋招",
    stage: "",
    dateField: "confirmedSubmittedAt",
    from: "2026-11-12",
    to: "2026-11-12",
  });
  assert.deepEqual(
    scope.map((a) => a.id),
    ["b"],
  );
  const counts = stageCounts([a, b]);
  assert.equal(counts.interview, 1);
  assert.equal(counts.closed, 1);
  assert.equal(counts.applied, 0);
});
