import type { ProfileData } from "../src/types.ts";

export interface FieldDefinition {
  key: string;
  label: string;
  aliases: string[];
  multiline?: boolean;
  placeholder?: string;
  choices?: string[];
}
export interface FieldGroup {
  key: keyof Omit<ProfileData, "resumeAssetId">;
  label: string;
  repeat: boolean;
  fields: FieldDefinition[];
  aliases?: string[];
}

// 编辑、简历预填和网页匹配使用同一套字段名。重复模块的首字段用于重导入时定位原条目。
const field = (
  key: string,
  label: string,
  aliases: string[] = [],
  options: Partial<Pick<FieldDefinition, "multiline" | "placeholder" | "choices">> = {},
): FieldDefinition => ({ key, label, aliases, ...options });
const long = { multiline: true };
const date = { placeholder: "YYYY-MM 或 YYYY-MM-DD" };
const city = { placeholder: "如杭州或浙江省绍兴，按网站选项填写" };
const start = field("startDate", "开始时间", ["开始日期"], date);
const end = field("endDate", "结束时间", ["结束日期"], date);
const proficiency = { choices: ["一般", "良好", "熟练", "精通"] };
const politicalStatus = field("politicalStatus", "政治面貌", [], { choices: ["中共党员", "团员", "民主党派", "群众", "中共预备党员", "其他"] });

export const FIELD_GROUPS: FieldGroup[] = [
  {
    key: "basic", label: "基本信息", repeat: false, aliases: ["个人信息", "个人资料"],
    fields: [
      field("name", "姓名", ["真实姓名", "中文名", "name", "fullname"]),
      field("ethnicity", "民族"),
      field("phone", "手机", ["电话", "手机号", "手机号码", "联系电话", "phone", "tel"]),
      field("email", "邮箱", ["电子邮箱", "email"]),
      field("documentType", "证件类型", ["证件种类"], { choices: ["身份证", "护照", "港澳居民来往内地通行证", "台湾居民来往内地通行证", "军人证", "港澳台居民居住证", "其他"] }),
      field("documentNumber", "证件号码", ["证件号"]),
      field("birthDate", "出生日期", ["生日"], { placeholder: "YYYY-MM-DD" }),
      field("gender", "性别", [], { choices: ["男", "女"] }),
      field("wechat", "微信号", ["微信"]),
      field("qq", "QQ", ["QQ号"]),
      politicalStatus,
      field("maritalStatus", "婚姻状况", [], { choices: ["未婚", "已婚", "离异", "丧偶", "其他"] }),
      field("household", "户籍", ["户籍所在地"]),
      field("hometown", "籍贯", [], city),
      field("studentOrigin", "生源地", [], city),
      field("height", "身高", [], { placeholder: "厘米" }),
      field("weight", "体重", [], { placeholder: "千克" }),
      field("health", "健康状况", [], { choices: ["健康", "良好", "有病史"] }),
      field("specialties", "特长"),
      field("workingYears", "工作年限", [], { placeholder: "年" }),
      field("emergencyName", "紧急联系人姓名"),
      field("emergencyPhone", "紧急联系人电话", ["紧急联系人手机"]),
      field("country", "国家/地区", ["国籍/地区"]),
      field("city", "现居城市", ["现居地", "所在地", "现居住地"]),
      field("address", "通信地址", ["通讯地址"]),
      field("website", "个人主页", ["个人网站"]),
      field("github", "GitHub"),
    ],
  },
  {
    key: "intentions", label: "求职意向", repeat: false,
    fields: [
      field("roles", "目标岗位", ["意向岗位", "期望岗位", "求职意向"]),
      field("cities", "目标城市", ["期望城市", "意向城市", "工作地点", "期望工作城市"], city),
      field("availableFrom", "到岗时间", ["预计入职时间", "可入职时间"], date),
      field("duration", "实习时长"),
      field("salary", "期望薪资", ["薪资要求", "期望月薪"], { placeholder: "月薪，元" }),
      field("employmentType", "求职类型"),
    ],
  },
  {
    key: "education", label: "教育经历", repeat: true, aliases: ["教育背景"],
    fields: [
      field("school", "学校", ["学校名称", "毕业院校", "院校"]),
      field("college", "学院（院系）", ["学院", "院系"]),
      field("major", "专业", ["专业名称"]),
      field("degree", "学历", [], { choices: ["博士研究生", "硕士研究生", "MBA", "本科", "专科", "中专", "高中", "初中", "小学", "其他"] }),
      field("academicDegree", "学位", [], { choices: ["学士", "双学士", "硕士", "博士", "MBA", "其他"] }),
      field("studyMode", "学习形式", [], { choices: ["全日制", "非全日制", "成人高等教育", "统招专升本", "自学考试", "非统专升本", "海外留学生", "网络教育", "其他"] }),
      field("startDate", "开始时间", ["入学时间", "入学日期", "开始日期"], date),
      field("endDate", "结束时间", ["毕业时间", "毕业日期", "结束日期"], date),
      field("gpa", "成绩 / GPA", ["GPA", "成绩", "绩点", "成绩（GPA）"]),
      field("ranking", "专业排名", ["排名"], { choices: ["前5%", "前10%", "前20%", "前30%", "前50%", "后50%", "后40%", "后30%", "后20%", "后10%"] }),
      field("overseas", "是否为海外教育经历", ["海外教育经历"], { choices: ["是", "否"] }),
      field("minor", "辅修/双学位专业", ["辅修专业"]),
      field("research", "研究方向"),
      field("advisor", "导师姓名"),
      field("thesis", "毕业论文"),
      field("courses", "相关课程", ["课程", "主修课程", "专业课程"], long),
      field("description", "校园经历", ["在校经历"], long),
    ],
  },
  {
    key: "experience", label: "工作经历", repeat: true, aliases: ["实习经历", "工作与实习", "工作经验"],
    fields: [
      field("company", "公司", ["公司名称", "单位名称"]),
      field("department", "部门", ["所在部门"]),
      field("title", "职位", ["岗位", "职位名称"]),
      field("type", "工作类型", ["经历类型"], { choices: ["实习", "正式工作"] }),
      field("startDate", "开始时间", ["入职时间", "开始日期"], date),
      field("endDate", "结束时间", ["离职时间", "结束日期"], date),
      field("salary", "工资", [], { placeholder: "元" }),
      field("reports", "下属人数"),
      field("responsibilities", "工作内容", ["职责", "工作职责"], long),
      field("achievements", "工作成果", ["成果", "业绩"], long),
      field("referenceName", "证明人姓名"),
      field("referenceTitle", "证明人职位"),
      field("referencePhone", "证明人联系方式", ["证明人电话"]),
      field("leavingReason", "离职原因"),
    ],
  },
  {
    key: "projects", label: "项目经历", repeat: true, aliases: ["项目经验"],
    fields: [
      field("name", "项目名称"),
      field("role", "项目角色", ["担任角色", "职位"]),
      start, end,
      field("technology", "技术栈", ["使用技术", "技术"]),
      field("url", "项目链接", ["项目地址"]),
      field("description", "项目介绍", ["项目描述", "项目内容"], long),
      field("contribution", "个人贡献", ["本人贡献", "本人职责"], long),
      field("results", "项目成果", [], long),
    ],
  },
  {
    key: "campus", label: "在校经历", repeat: true, aliases: ["校园经历", "校园实践"],
    fields: [
      field("title", "职位", ["担任职务", "职务"]),
      field("type", "经历类型", [], { choices: ["社团组织", "社会实践"] }),
      field("organization", "组织名称", ["社团名称"]),
      field("activity", "实践名称"),
      start, end,
      field("responsibilities", "工作内容", ["职责"], long),
    ],
  },
  {
    key: "awards", label: "获奖情况", repeat: true, aliases: ["获奖经历", "荣誉奖励"],
    fields: [
      field("name", "奖励名称", ["奖项名称"]),
      field("date", "获奖时间", ["获奖日期"], date),
      field("issuer", "颁奖机构", ["颁奖单位"]),
      field("level", "奖励等级", ["奖项级别"], { choices: ["国际级", "国家级", "省级", "市级", "县级", "校级", "院级", "其他"] }),
      field("description", "奖励描述", ["奖励说明"], long),
    ],
  },
  {
    key: "languages", label: "外语能力", repeat: true, aliases: ["外语经历"],
    fields: [
      field("language", "外语语种", ["语种"]),
      field("certificate", "证书名称"),
      field("level", "英语水平", [], { choices: ["CET-4（四级）", "CET-6（六级）", "TEM-4（专业四级）", "TEM-8（专业八级）", "IELTS（雅思）", "TOEFL（托福）", "GRE", "GMAT"] }),
      field("score", "成绩", ["分数"]),
      field("proficiency", "掌握程度", [], { choices: ["入门", "日常会话", "商务会话", "无障碍沟通", "母语"] }),
      field("speaking", "听说能力", [], proficiency),
      field("writing", "读写能力", [], proficiency),
    ],
  },
  {
    key: "computerSkills", label: "计算机技能", repeat: true,
    fields: [field("name", "技能类型", ["技能名称"]), field("proficiency", "掌握程度", [], proficiency)],
  },
  {
    key: "certificates", label: "资格证书", repeat: true, aliases: ["证书与奖励", "证书"],
    fields: [
      field("name", "证书名称", ["证书", "证书 / 奖励"]),
      field("number", "证书编号"),
      field("date", "获得时间", ["颁发时间"], date),
      field("issuer", "颁发机构", ["发证机构"]),
      field("description", "证书说明", ["说明"], long),
    ],
  },
  {
    key: "family", label: "家庭情况", repeat: true, aliases: ["家庭成员", "家庭成员信息"],
    fields: [
      field("name", "姓名"), field("relation", "关系", [], { choices: ["父亲", "母亲", "哥哥", "姐姐", "弟弟", "妹妹", "妻子", "丈夫", "儿子", "女儿", "其他"] }),
      field("phone", "电话", ["手机"]), field("company", "公司"), field("title", "职位"), politicalStatus,
    ],
  },
  {
    key: "papers", label: "论文期刊", repeat: true, aliases: ["发表论文"],
    fields: [
      field("name", "论文名称", ["论文题目"]),
      field("date", "发表时间", [], date),
      field("journal", "刊物名称", ["期刊名称"]),
      field("level", "刊物层级", [], { choices: ["SCI一区", "SCI二区", "SCI三区", "中文核心刊物", "其他刊物"] }),
      field("author", "论文作者", [], { choices: ["共同第一作者", "第一作者", "第二作者", "第三作者", "其他作者"] }),
      field("impactFactor", "期刊影响因子"),
      field("url", "论文链接"),
      field("description", "论文描述", [], long),
    ],
  },
  {
    key: "patents", label: "专利", repeat: true, aliases: ["专利情况"],
    fields: [
      field("name", "专利名称"),
      field("date", "发表时间", [], date),
      field("number", "专利编号", ["专利号"]),
      field("type", "专利类型", [], { choices: ["发明专利", "实用新型专利", "外观设计专利"] }),
      field("results", "专利成果", [], long),
    ],
  },
  { key: "selfEvaluation", label: "自我评价", repeat: false, fields: [field("text", "自我评价", ["自我介绍"], long)] },
  { key: "hobbies", label: "兴趣爱好", repeat: false, fields: [field("text", "兴趣爱好", [], long)] },
  {
    key: "portfolio", label: "作品集", repeat: true,
    fields: [field("name", "作品名称"), field("url", "作品链接"), field("description", "描述", ["作品描述"], long)],
  },
  {
    key: "competitions", label: "竞赛", repeat: true, aliases: ["竞赛经历"],
    fields: [field("name", "竞赛名称"), field("date", "参与时间", [], date), field("description", "详情内容", [], long)],
  },
  {
    key: "skills", label: "技能与语言", repeat: false, aliases: ["专业技能", "技能"],
    fields: [field("technical", "技术技能", ["专业技能"], long), field("languages", "语言能力", ["外语水平"], long)],
  },
  {
    key: "answers", label: "自定义问答", repeat: true,
    fields: [field("question", "题目", [], long), field("answer", "回答", [], long)],
  },
];
