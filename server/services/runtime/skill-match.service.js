const DEFAULTS = {
  semanticWeight: 0.7,
  recallThreshold: 0.12,
  priorValue: 0.65,
};

const CONCEPTS = [
  ["schedule", ["schedule", "calendar", "meeting", "日程", "日历", "会议", "安排", "时间表", "计划表"]],
  ["presentation", ["presentation", "slides", "slide", "ppt", "pptx", "演示文稿", "幻灯片", "汇报"]],
  ["code", ["code", "coding", "implementation", "software", "api", "backend", "frontend", "代码", "实现", "开发", "接口", "后端", "前端"]],
  ["structure", ["structured", "structure", "format", "schema", "json", "summary", "结构", "格式", "字段", "摘要", "整理"]],
  ["travel", ["travel", "trip", "route", "itinerary", "recommendation", "旅行", "路线", "行程", "攻略", "推荐", "去哪玩"]],
  ["document", ["document", "pdf", "latex", "table", "extract", "文档", "论文", "表格", "抽取", "提取"]],
  ["communication", ["chat", "conversation", "meeting transcript", "message", "群聊", "聊天", "对话", "会议记录"]],
  ["history", ["history", "revision", "version", "log", "timeline", "历史", "修订", "版本", "日志", "轨迹"]],
  ["behavior", ["behavior", "activity", "transaction", "fitness", "game log", "行为", "活动", "交易", "健身", "游戏记录"]],
];

const STOPWORDS = new Set([
  "the", "a", "an", "and", "or", "to", "of", "for", "in", "on", "with", "from", "by", "is", "are", "be", "this", "that",
  "用户", "任务", "当前", "需要", "进行", "一个", "以及", "使用", "生成", "结果", "相关", "支持", "要求",
]);

export function rankSkillsByPower(goal, skills, config = {}) {
  return skills
    .map((skill) => ({ skill, match: scoreSkillAgainstTask(goal, skill, config) }))
    .filter((item) => item.match.activation_pass && item.match.recall_pass)
    .sort((left, right) => right.match.power - left.match.power || right.match.m - left.match.m || left.skill.id.localeCompare(right.skill.id));
}

export function scoreSkillAgainstTask(goal, skill, config = {}) {
  const options = { ...DEFAULTS, ...config };
  const taskProfile = buildTaskProfile(goal);
  const skillProfile = buildSkillProfile(skill);
  const requiredTags = requiredTriggerTags(skill);
  const activationPass = requiredTags.every((tag) => taskProfile.expanded.has(normalizeToken(tag)));
  const semantic = semanticSimilarity(taskProfile, skillProfile);
  const tag = tagSimilarity(taskProfile.concepts, skillProfile.tags);
  const m = activationPass
    ? clamp(options.semanticWeight * semantic + (1 - options.semanticWeight) * tag)
    : 0;
  const coverage = asymmetricCoverage(taskProfile.informative, skillProfile.expanded);
  const specificity = asymmetricCoverage(skillProfile.focus, taskProfile.expanded);
  const problemSolvingAbility = Math.sqrt(coverage * specificity);
  const valuePrior = clamp(Number(
    skill.algorithm_metadata?.value_last
    ?? skill.algorithm_metadata?.last_value_gate?.V
    ?? skill.algorithm_metadata?.phi_last
    ?? skill.algorithm_metadata?.last_value_gate_phi
    ?? skill.quality_score
    ?? options.priorValue
    ?? options.priorPhi,
  ) || options.priorValue || options.priorPhi);
  const power = clamp(m * problemSolvingAbility * valuePrior);
  return {
    activation_pass: activationPass,
    required_trigger_tags: requiredTags,
    task_tags: [...taskProfile.concepts],
    m_sem: round(semantic),
    m_tag: round(tag),
    m: round(m),
    coverage: round(coverage),
    specificity: round(specificity),
    problem_solving_ability: round(problemSolvingAbility),
    value_prior: round(valuePrior),
    phi_prior: round(valuePrior),
    power: round(power),
    recall_threshold: options.recallThreshold,
    recall_pass: activationPass && m >= options.recallThreshold,
    formula: "Power(q,s)=m(q,s)*sqrt(Cov(q,s)*Spec(q,s))*value_prior(s)",
  };
}

export function requiredTriggerTags(skill) {
  const direct = skill.must_trigger_tags || skill.required_trigger_tags;
  const metadata = skill.algorithm_metadata?.must_trigger_tags || skill.algorithm_metadata?.required_trigger_tags;
  const content = String(skill.content || "").match(/^(?:must_trigger_tags|required_trigger_tags):\s*(.+)$/mi)?.[1];
  return normalizeTagList(direct || metadata || content || []);
}

export function inferTaskConcepts(text) {
  const lowered = String(text || "").toLowerCase();
  const concepts = [];
  for (const [concept, terms] of CONCEPTS) {
    if (terms.some((term) => lowered.includes(term.toLowerCase()))) concepts.push(concept);
  }
  return [...new Set(concepts)];
}

function buildTaskProfile(goal) {
  const tokens = tokenize(goal);
  const concepts = new Set(inferTaskConcepts(goal));
  return {
    tokens,
    informative: new Set(tokens.filter((token) => !STOPWORDS.has(token))),
    concepts,
    expanded: expandTokens(tokens, concepts),
  };
}

function buildSkillProfile(skill) {
  const tags = new Set(normalizeTagList(skill.tags || []));
  const focusText = `${skill.name || ""} ${skill.description || ""} ${(skill.tags || []).join(" ")} ${skill.activation_condition || ""}`;
  const allText = `${focusText} ${skill.content || ""}`;
  const focusTokens = tokenize(focusText).filter((token) => !STOPWORDS.has(token));
  const allTokens = tokenize(allText);
  const concepts = new Set([...inferTaskConcepts(allText), ...tags]);
  return {
    tags,
    focus: expandTokens(focusTokens, concepts),
    expanded: expandTokens(allTokens, concepts),
  };
}

function semanticSimilarity(taskProfile, skillProfile) {
  if (!taskProfile.informative.size || !skillProfile.expanded.size) return 0;
  const direct = asymmetricCoverage(taskProfile.informative, skillProfile.expanded);
  const conceptOverlap = jaccard(taskProfile.concepts, skillProfile.tags);
  return clamp(0.8 * direct + 0.2 * conceptOverlap);
}

function tagSimilarity(taskTags, skillTags) {
  if (!taskTags.size || !skillTags.size) return 0;
  return jaccard(taskTags, skillTags);
}

function asymmetricCoverage(required, provided) {
  if (!required.size) return 0;
  let matched = 0;
  for (const token of required) {
    if (provided.has(token) || conceptForToken(token).some((concept) => provided.has(concept))) matched += 1;
  }
  return clamp(matched / required.size);
}

function expandTokens(tokens, concepts = new Set()) {
  const expanded = new Set(tokens.map(normalizeToken).filter(Boolean));
  for (const concept of concepts) expanded.add(normalizeToken(concept));
  for (const token of [...expanded]) {
    for (const concept of conceptForToken(token)) expanded.add(concept);
  }
  return expanded;
}

function conceptForToken(token) {
  const normalized = normalizeToken(token);
  return CONCEPTS
    .filter(([, terms]) => terms.some((term) => normalizeToken(term) === normalized))
    .map(([concept]) => concept);
}

function tokenize(text) {
  const lowered = String(text || "").toLowerCase();
  const latin = lowered.match(/[a-z0-9_]+/g) || [];
  const chineseRuns = lowered.match(/[\u4e00-\u9fff]{2,}/g) || [];
  const chinese = chineseRuns.flatMap((run) => {
    const parts = [run];
    for (let index = 0; index < run.length - 1; index += 1) parts.push(run.slice(index, index + 2));
    return parts;
  });
  return [...new Set([...latin, ...chinese].map(normalizeToken).filter(Boolean))];
}

function normalizeTagList(value) {
  const list = Array.isArray(value) ? value : String(value || "").split(",");
  return [...new Set(list.map(normalizeToken).filter(Boolean))];
}

function normalizeToken(value) {
  return String(value || "").trim().toLowerCase().replace(/[\s-]+/g, "_");
}

function jaccard(left, right) {
  if (!left.size && !right.size) return 0;
  let intersection = 0;
  for (const item of left) if (right.has(item)) intersection += 1;
  return intersection / (left.size + right.size - intersection);
}

function clamp(value) {
  return Math.max(0, Math.min(1, Number(value || 0)));
}

function round(value) {
  return Math.round(clamp(value) * 1000) / 1000;
}
