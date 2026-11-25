// Synthetic presentation scenario. Never used by the production memory modules.
export const topics = ['企业身份', '股权与控制', '主营业务', '产品与服务', '经营模式', '行业定位', '客户与供应商', '核心竞争力', '组织与治理', '财务经营特征', '战略方向', '重大历史变化'];
export const coreTopics = topics.slice(0, 6);
export type Source = { id: string; title: string; kind: string; date: string; sections: { anchor: string; title: string; text: string }[] };
export type Version = { version: number; date: string; body: string; sourceIds: string[]; reason: string };
export type Memory = { id: string; topic: string; title: string; status: '已核验' | '待复核'; period: string; keywords: string[]; versions: Version[] };

export const sources: Source[] = [
  { id: 'DOC-001', title: '2025 年度报告', kind: '年报', date: '2026-03-18', sections: [
    { anchor: 'A01', title: '企业简介 · 第 5 页', text: '【虚构材料】澜虎机器人是一家工业自动化装备企业，围绕工业机器人及制造业自动化需求开展业务。' },
    { anchor: 'A02', title: '股东信息 · 第 12 页', text: '【虚构材料】截至 2025 年末，创始团队通过直接持股与员工持股平台保持实际控制。' },
    { anchor: 'A03', title: '主营业务 · 第 18 页', text: '【虚构材料】公司提供工业机器人、自动化产线及系统集成服务，应用于汽车零部件、3C 电子和新能源装备。' },
    { anchor: 'A04', title: '经营模式 · 第 21 页', text: '【虚构材料】公司通过直销及行业合作伙伴拓展客户，以项目制完成方案设计、设备交付和集成调试。' },
    { anchor: 'A05', title: '行业分析 · 第 9 页', text: '【虚构材料】公司业务处于工业自动化产业链的机器人及系统集成环节。公司自述重视工程交付、行业适配与售后响应能力。' },
  ] },
  { id: 'DOC-002', title: '公司业务介绍', kind: '资料', date: '2025-06-10', sections: [
    { anchor: 'B01', title: '产品与服务 · 第 3 节', text: '【虚构材料】主要产品包括多关节工业机器人及自动化工作站；服务包括产线集成、调试和运维。' },
  ] },
  { id: 'DOC-003', title: '投资者交流记录', kind: '纪要', date: '2025-09-22', sections: [
    { anchor: 'C01', title: '售后服务 · 问答 2', text: '【虚构材料】公司表示，备件供应与运维服务是项目交付后的业务组成部分。该陈述为公司主张，未披露独立量化贡献。' },
  ] },
  { id: 'DOC-004', title: '2024 年度报告', kind: '年报', date: '2025-04-16', sections: [
    { anchor: 'D01', title: '主营业务 · 第 16 页', text: '【虚构材料】公司提供工业机器人及自动化产线集成服务，应用于汽车零部件和 3C 电子制造。' },
    { anchor: 'D02', title: '经营模式 · 第 20 页', text: '【虚构材料】公司通过直销与行业合作伙伴拓展客户，采用项目制完成方案设计、设备交付与集成调试。' },
  ] },
];

export const memories: Memory[] = [
  { id: 'MEM-001', topic: '主营业务', title: '工业机器人与智能制造解决方案', status: '已核验', period: '2025 年度', keywords: ['业务', '主营', '制造', '解决方案', '做什么'], versions: [
    { version: 2, date: '2026-03-18', body: '公司以工业机器人为核心，向客户提供自动化产线和系统集成服务，应用于汽车零部件、3C 电子和新能源装备等场景。', sourceIds: ['A03'], reason: '年报新增新能源装备应用场景，保留已有业务描述。' },
    { version: 1, date: '2025-04-16', body: '公司以工业机器人为核心，向客户提供自动化产线和系统集成服务，应用于汽车零部件和 3C 电子等场景。', sourceIds: ['D01'], reason: '基于 2024 年度报告建立主营业务认知。' },
  ] },
  { id: 'MEM-002', topic: '经营模式', title: '项目交付与后续服务构成经营路径', status: '已核验', period: '2025 年度', keywords: ['盈利', '经营', '模式', '收入', '交付', '赚钱', '运维'], versions: [
    { version: 2, date: '2025-09-22', body: '公司通过直销与行业合作伙伴拓展客户，以项目制完成方案设计、设备交付和集成调试。公司表示，备件与运维是交付后的业务组成部分，具体收入贡献尚无足够资料。', sourceIds: ['D02', 'C01'], reason: '补充有归属的公司主张；未推断服务收入占比。' },
    { version: 1, date: '2025-04-16', body: '公司通过直销与行业合作伙伴拓展客户，以项目制完成方案设计、设备交付和集成调试。', sourceIds: ['D02'], reason: '建立项目交付模式记忆。' },
  ] },
  { id: 'MEM-003', topic: '股权与控制', title: '创始团队保持实际控制', status: '已核验', period: '截至 2025 年末', keywords: ['股权', '股东', '控制', '创始', '谁控制'], versions: [{ version: 1, date: '2026-03-18', body: '截至 2025 年末，创始团队通过直接持股与员工持股平台保持对公司的实际控制。现有材料未提供可核对的持股比例。', sourceIds: ['A02'], reason: '记录控制关系及信息缺口。' }] },
  { id: 'MEM-004', topic: '行业定位', title: '位于机器人与系统集成环节', status: '待复核', period: '2025 年度', keywords: ['行业', '产业链', '市场', '竞争', '优势'], versions: [{ version: 1, date: '2026-03-18', body: '公司位于工业自动化产业链的机器人与系统集成环节。公司自述重视工程交付、行业适配和售后响应能力；其竞争优势尚需更多独立资料支持。', sourceIds: ['A05'], reason: '区分行业事实与公司自述，保留待复核标记。' }] },
  { id: 'MEM-005', topic: '企业身份', title: '面向制造业的工业自动化装备企业', status: '已核验', period: '2025 年度', keywords: ['身份', '简介', '是谁', '背景', '介绍'], versions: [{ version: 1, date: '2026-03-18', body: '澜虎机器人是一家工业自动化装备企业，围绕工业机器人及制造业自动化需求开展业务。上市代码、成立时间与总部位置暂无足够资料。', sourceIds: ['A01'], reason: '建立企业身份，未知字段保持未知。' }] },
  { id: 'MEM-006', topic: '产品与服务', title: '机器人、自动化工作站与集成服务', status: '已核验', period: '2025 年度', keywords: ['产品', '服务', '机器人', '工作站', '核心产品'], versions: [{ version: 1, date: '2025-06-10', body: '主要产品包括多关节工业机器人和自动化工作站，配套提供产线集成、调试与运维服务。现有材料没有给出具体型号及技术参数。', sourceIds: ['B01'], reason: '根据业务介绍建立产品与服务主题。' }] },
];

export function sourceFor(anchor: string) {
  const source = sources.find((item) => item.sections.some((section) => section.anchor === anchor));
  const section = source?.sections.find((item) => item.anchor === anchor);
  return source && section ? { source, section } : undefined;
}

// Deterministic presentation-only keyword matching; no model scores or production retrieval claims.
export function searchDemo(query: string, topic: string, verifiedOnly: boolean) {
  const clean = query.toLowerCase().trim();
  return memories.filter((memory) => {
    if (topic !== '全部主题' && memory.topic !== topic) return false;
    if (verifiedOnly && memory.status !== '已核验') return false;
    if (!clean) return true;
    return memory.keywords.some((word) => clean.includes(word)) || `${memory.title}${memory.versions[0]!.body}`.toLowerCase().includes(clean);
  });
}
