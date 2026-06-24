import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { createArtifact } from "../../models/artifact.model.js";

const PPTX_MIME = "application/vnd.openxmlformats-officedocument.presentationml.presentation";
const OPENCLAW_OUTPUT_DIRS = [
  process.env.OPENCLAW_OUTPUT_DIR,
  path.join(os.homedir(), ".openclaw", "workspace", "output"),
].filter(Boolean);

export class ArtifactService {
  constructor({ repo, artifactsDir }) {
    this.repo = repo;
    this.artifactsDir = artifactsDir;
    fs.mkdirSync(this.artifactsDir, { recursive: true });
  }

  createArtifactsForExecution({ task, subtask, execution, result }) {
    if (!shouldCreatePresentationArtifact(task, subtask)) return [];
    const existing = this.repo.allBy("artifacts", "execution_id", execution.id);
    if (existing.length) return existing;
    if (isDeliveryReviewSubtask(subtask) && this.artifactsForTask(task.id).some((artifact) => artifact.type === "presentation")) {
      return [];
    }
    const sourcePptxPath = findGeneratedPptxPath(result);

    const dir = path.join(this.artifactsDir, task.id);
    fs.mkdirSync(dir, { recursive: true });
    const title = `${safeTitle(task.question)} PPT`;
    const artifactIdPathPart = `presentation_${Date.now()}.pptx`;
    const filePath = path.join(dir, artifactIdPathPart);
    if (sourcePptxPath) fs.copyFileSync(sourcePptxPath, filePath);
    const slides = sourcePptxPath ? extractSlidesFromPptx(filePath) : slidesFromResult(task.question, result);
    if (!sourcePptxPath) writePptx(filePath, { title, slides });
    const stat = fs.statSync(filePath);
    const artifact = createArtifact({
      taskId: task.id,
      subtaskId: subtask.id,
      executionId: execution.id,
      type: "presentation",
      title,
      filename: artifactIdPathPart,
      mimeType: PPTX_MIME,
      filePath,
      sizeBytes: stat.size,
      metadata: {
        slide_count: slides.length,
        slides,
        source: sourcePptxPath ? "openclaw_generated_file" : "mvp_fallback_generator",
        source_path: sourcePptxPath || null,
      },
    });
    return [this.repo.upsert("artifacts", artifact)];
  }

  artifactsForTask(taskId) {
    const artifacts = this.repo
      .allBy("artifacts", "task_id", taskId)
      .map((artifact) => this.hydrateFromOpenClawFile(artifact));
    return canonicalArtifacts(artifacts);
  }

  requireArtifact(artifactId) {
    let artifact = this.repo.get("artifacts", artifactId);
    if (!artifact) throw new Error(`artifacts:${artifactId} not found`);
    artifact = this.hydrateFromOpenClawFile(artifact);
    if (!fs.existsSync(artifact.file_path)) throw new Error(`artifact file missing: ${artifactId}`);
    return artifact;
  }

  hydrateFromOpenClawFile(artifact) {
    if (artifact.type !== "presentation") return artifact;
    const sourcePptxPath = this.findSourcePptxPath(artifact);
    if (!sourcePptxPath) return artifact;
    const sourceStat = fs.statSync(sourcePptxPath);
    const currentSize = fs.existsSync(artifact.file_path) ? fs.statSync(artifact.file_path).size : 0;
    if (
      artifact.metadata?.source === "openclaw_generated_file"
      && artifact.metadata?.source_path === sourcePptxPath
      && currentSize === sourceStat.size
    ) {
      return artifact;
    }
    fs.mkdirSync(path.dirname(artifact.file_path), { recursive: true });
    fs.copyFileSync(sourcePptxPath, artifact.file_path);
    const slides = extractSlidesFromPptx(artifact.file_path);
    const stat = fs.statSync(artifact.file_path);
    return this.repo.update("artifacts", artifact.id, {
      filename: path.basename(sourcePptxPath),
      size_bytes: stat.size,
      metadata: {
        ...(artifact.metadata || {}),
        slide_count: slides.length,
        slides,
        source: "openclaw_generated_file",
        source_path: sourcePptxPath,
      },
    });
  }

  findSourcePptxPath(artifact) {
    const task = this.repo.get("tasks", artifact.task_id);
    const subtasks = this.repo.allBy("subtasks", "task_id", artifact.task_id);
    const executions = this.repo.allBy("executions", "task_id", artifact.task_id);
    const relatedTasks = this.relatedTasks(task).filter((item) => item.id !== artifact.task_id);
    const relatedSubtasks = relatedTasks.flatMap((item) => this.repo.allBy("subtasks", "task_id", item.id));
    const relatedExecutions = relatedTasks.flatMap((item) => this.repo.allBy("executions", "task_id", item.id));
    const sources = [
      artifact.metadata?.source_path,
      JSON.stringify(artifact.metadata || {}),
      task?.final_result,
      task?.question,
      this.repo.get("executions", artifact.execution_id)?.result,
      this.repo.get("subtasks", artifact.subtask_id)?.result,
      this.repo.get("subtasks", artifact.subtask_id)?.user_answer,
      ...subtasks.flatMap((subtask) => [subtask.result, subtask.user_answer]),
      ...executions.map((execution) => execution.result),
      ...relatedTasks.flatMap((item) => [item.final_result, item.question]),
      ...relatedSubtasks.flatMap((subtask) => [subtask.result, subtask.user_answer]),
      ...relatedExecutions.map((execution) => execution.result),
    ].filter(Boolean);
    return findBestGeneratedPptxPath(sources);
  }

  relatedTasks(task) {
    if (!task?.question) return [];
    const questionKey = normalizeTaskQuestion(task.question);
    return this.repo.list("tasks").filter((item) => (
      item.id !== task.id
      && normalizeTaskQuestion(item.question) === questionKey
    ));
  }

  readArtifact(artifactId) {
    const artifact = this.requireArtifact(artifactId);
    return { artifact, body: fs.readFileSync(artifact.file_path) };
  }

  renderArtifactPreview(artifactId) {
    const artifact = this.requireArtifact(artifactId);
    const slides = artifact.metadata?.slides || [];
    return `<!doctype html>
<html lang="zh-CN">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>${escapeHtml(artifact.title)}</title>
    <style>
      body { margin: 0; font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; background: #f4f7fb; color: #17202a; }
      main { width: min(960px, 100%); margin: 0 auto; padding: 24px; }
      header { display: flex; justify-content: space-between; align-items: center; gap: 16px; margin-bottom: 18px; }
      nav { display: flex; gap: 12px; flex-wrap: wrap; }
      a { color: #1f8a70; font-weight: 700; text-decoration: none; }
      .note { color: #657286; margin: -8px 0 18px; }
      section { border: 1px solid #d9e1ec; border-radius: 8px; background: #fff; padding: 22px; margin-bottom: 14px; }
      h1 { margin: 0; font-size: 26px; }
      h2 { margin: 0 0 12px; font-size: 20px; }
      ul { margin: 0; padding-left: 22px; }
      li { margin: 8px 0; }
    </style>
  </head>
  <body>
    <main>
      <header>
        <h1>${escapeHtml(artifact.title)}</h1>
        <nav>
          <a href="/lab.html?task=${encodeURIComponent(artifact.task_id)}">返回任务</a>
          <a href="${artifact.download_url}">下载 PPTX</a>
        </nav>
      </header>
      <p class="note">这是浏览器文本预览；真实版式、图片和动画效果请以下载后的 PPTX 文件为准。</p>
      ${slides.map((slide, index) => `<section>
        <p>Slide ${index + 1}</p>
        <h2>${escapeHtml(slide.title)}</h2>
        <ul>${slide.bullets.map((item) => `<li>${escapeHtml(item)}</li>`).join("")}</ul>
      </section>`).join("")}
    </main>
  </body>
</html>`;
  }
}

function isPresentationTask(text = "") {
  const lowered = String(text).toLowerCase();
  return ["ppt", "pptx", "presentation", "slides", "deck", "幻灯", "演示文稿", "汇报"].some((keyword) => lowered.includes(keyword));
}

function shouldCreatePresentationArtifact(task, subtask) {
  const isPresentation = isPresentationTask(task.question) || isPresentationTask(subtask.goal);
  if (!isPresentation) return false;
  const goal = String(subtask.goal || "").toLowerCase();
  return ["生成 pptx", "pptx 文件", "artifact", "下载入口", "保存为可下载", "生成文件"].some((keyword) => goal.includes(keyword));
}

function isDeliveryReviewSubtask(subtask) {
  const goal = String(subtask.goal || "").toLowerCase();
  return ["复核", "review", "下载入口", "返回查看", "final"].some((keyword) => goal.includes(keyword));
}

function canonicalArtifacts(artifacts) {
  const presentations = artifacts
    .filter((artifact) => artifact.type === "presentation")
    .sort(comparePresentationArtifacts);
  const others = artifacts.filter((artifact) => artifact.type !== "presentation");
  return [...others, ...presentations.slice(0, 1)].sort((a, b) => {
    const createdA = Date.parse(a.created_at || "") || 0;
    const createdB = Date.parse(b.created_at || "") || 0;
    return createdA - createdB;
  });
}

function comparePresentationArtifacts(a, b) {
  const scoreA = presentationArtifactScore(a);
  const scoreB = presentationArtifactScore(b);
  for (let index = 0; index < scoreA.length; index += 1) {
    if (scoreA[index] !== scoreB[index]) return scoreB[index] - scoreA[index];
  }
  return String(a.id).localeCompare(String(b.id));
}

function presentationArtifactScore(artifact) {
  return [
    artifact.metadata?.source === "openclaw_generated_file" ? 1 : 0,
    Number(artifact.size_bytes || 0),
    Date.parse(artifact.created_at || "") || 0,
  ];
}

function findGeneratedPptxPath(text = "") {
  return rankPptxCandidates(extractPptxPathCandidates(text))[0] || null;
}

function findBestGeneratedPptxPath(sources = []) {
  return rankPptxCandidates(sources.flatMap((source) => extractPptxPathCandidates(source)))[0] || null;
}

function extractPptxPathCandidates(text = "") {
  const value = String(text || "");
  const matches = [
    ...(value.match(/\/[^\n\r`)\]]+?\.pptx/g) || []),
    ...(value.match(/(?:^|[\s([`"'：:])((?:\.\/)?output\/[^\n\r`)\]]+?\.pptx)/g) || []).map((item) => item.replace(/^[\s([`"'：:]+/, "")),
    ...(value.match(/(?:^|[\s([`"'：:])(workspace\/output\/[^\n\r`)\]]+?\.pptx)/g) || []).map((item) => item.replace(/^[\s([`"'：:]+/, "")),
  ];
  return [...new Set(matches.map(cleanPptxPathCandidate).flatMap(resolvePptxPathCandidate).filter(Boolean))];
}

function cleanPptxPathCandidate(value) {
  return String(value || "")
    .trim()
    .replace(/^file:\/\//, "")
    .replace(/^['"`]+|['"`.,，。;；:：]+$/g, "")
    .replace(/\\ /g, " ");
}

function resolvePptxPathCandidate(candidate) {
  if (!candidate) return [];
  if (path.isAbsolute(candidate)) return [candidate];
  const normalized = candidate.replace(/^\.\//, "");
  if (normalized.startsWith("output/")) {
    const relative = normalized.slice("output/".length);
    return OPENCLAW_OUTPUT_DIRS.map((dir) => path.join(dir, relative));
  }
  if (normalized.startsWith("workspace/output/")) {
    const relative = normalized.slice("workspace/output/".length);
    return OPENCLAW_OUTPUT_DIRS.map((dir) => path.join(dir, relative));
  }
  return [];
}

function rankPptxCandidates(candidates = []) {
  return [...new Set(candidates)]
    .filter((item) => item && fs.existsSync(item) && fs.statSync(item).isFile())
    .sort((a, b) => {
      const statA = fs.statSync(a);
      const statB = fs.statSync(b);
      if (statA.size !== statB.size) return statB.size - statA.size;
      return statB.mtimeMs - statA.mtimeMs;
    });
}

function slidesFromResult(question, result) {
  const sectionSlides = slidesFromStructuredResult(question, result);
  if (sectionSlides.length) return sectionSlides;
  const lines = String(result || question || "")
    .split(/\n+/)
    .map(cleanPresentationText)
    .filter((line) => line && !line.includes("后续可接入专业 PPT 生成器"));
  const title = safeTitle(question);
  const chunks = chunkLines(lines.length ? lines : ["目标说明", "关键内容", "执行计划", "总结"], 4);
  const slides = [
    { title, bullets: ["根据用户任务生成的 PPTX 文件", "请下载 PPTX 查看真实版式"] },
    ...chunks.slice(0, 5).map((chunk, index) => ({
      title: index === 0 ? "核心内容" : `内容 ${index + 1}`,
      bullets: chunk.slice(0, 5),
    })),
  ];
  return slides.slice(0, 6);
}

function slidesFromStructuredResult(question, result) {
  const text = String(result || "");
  const matches = [...text.matchAll(/\*\*第\s*(\d+)\s*页[｜|:：]\s*([^*\n]+)\*\*([\s\S]*?)(?=\n---|\n\s*\*\*第\s*\d+\s*页|$)/g)];
  if (!matches.length) return [];
  return matches.slice(0, 12).map((match) => {
    const bodyLines = match[3]
      .split(/\n+/)
      .map(cleanPresentationText)
      .filter((line) => line && !["正文要点：", "配图建议：", "配图/图表建议：", "素材需求：", "演讲备注："].includes(line))
      .slice(0, 8);
    return {
      title: cleanPresentationText(match[2]) || safeTitle(question),
      bullets: bodyLines.length ? bodyLines : ["请下载 PPTX 查看完整内容"],
    };
  });
}

function extractSlidesFromPptx(filePath) {
  try {
    const entries = readZipEntries(fs.readFileSync(filePath));
    const slideEntries = Object.entries(entries)
      .filter(([name]) => /^ppt\/slides\/slide\d+\.xml$/.test(name))
      .sort(([a], [b]) => slideNumber(a) - slideNumber(b));
    const slides = slideEntries.map(([, data], index) => {
      const texts = extractDrawingTexts(data.toString("utf8")).map(cleanPresentationText).filter(Boolean);
      return {
        title: texts[0] || `Slide ${index + 1}`,
        bullets: texts.slice(1, 8),
      };
    }).filter((slide) => slide.title || slide.bullets.length);
    return slides.length ? slides : [{ title: path.basename(filePath, ".pptx"), bullets: ["请下载 PPTX 查看完整内容"] }];
  } catch {
    return [{ title: path.basename(filePath, ".pptx"), bullets: ["请下载 PPTX 查看完整内容"] }];
  }
}

function readZipEntries(buffer) {
  const eocdOffset = findEndOfCentralDirectory(buffer);
  if (eocdOffset < 0) throw new Error("invalid pptx zip");
  const entryCount = buffer.readUInt16LE(eocdOffset + 10);
  let centralOffset = buffer.readUInt32LE(eocdOffset + 16);
  const entries = {};
  for (let index = 0; index < entryCount; index += 1) {
    if (buffer.readUInt32LE(centralOffset) !== 0x02014b50) throw new Error("invalid central directory");
    const method = buffer.readUInt16LE(centralOffset + 10);
    const compressedSize = buffer.readUInt32LE(centralOffset + 20);
    const nameLength = buffer.readUInt16LE(centralOffset + 28);
    const extraLength = buffer.readUInt16LE(centralOffset + 30);
    const commentLength = buffer.readUInt16LE(centralOffset + 32);
    const localOffset = buffer.readUInt32LE(centralOffset + 42);
    const name = buffer.slice(centralOffset + 46, centralOffset + 46 + nameLength).toString("utf8");
    entries[name] = readZipEntryData(buffer, localOffset, method, compressedSize);
    centralOffset += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}

function readZipEntryData(buffer, localOffset, method, compressedSize) {
  if (buffer.readUInt32LE(localOffset) !== 0x04034b50) throw new Error("invalid local header");
  const nameLength = buffer.readUInt16LE(localOffset + 26);
  const extraLength = buffer.readUInt16LE(localOffset + 28);
  const dataStart = localOffset + 30 + nameLength + extraLength;
  const compressed = buffer.slice(dataStart, dataStart + compressedSize);
  if (method === 0) return compressed;
  if (method === 8) return zlib.inflateRawSync(compressed);
  throw new Error(`unsupported zip compression method: ${method}`);
}

function findEndOfCentralDirectory(buffer) {
  for (let offset = buffer.length - 22; offset >= 0; offset -= 1) {
    if (buffer.readUInt32LE(offset) === 0x06054b50) return offset;
  }
  return -1;
}

function extractDrawingTexts(xml) {
  return [...xml.matchAll(/<a:t>([\s\S]*?)<\/a:t>/g)].map((match) => xmlUnescape(match[1]));
}

function slideNumber(name) {
  return Number(name.match(/slide(\d+)\.xml/)?.[1] || 0);
}

function cleanPresentationText(value) {
  return String(value ?? "")
    .trim()
    .replace(/^[-*]\s*/, "")
    .replace(/\*\*/g, "")
    .replace(/`/g, "")
    .replace(/\[(.*?)\]\((.*?)\)/g, "$1")
    .replace(/\s{2,}/g, " ")
    .trim();
}

function chunkLines(lines, size) {
  const chunks = [];
  for (let index = 0; index < lines.length; index += size) chunks.push(lines.slice(index, index + size));
  return chunks;
}

function safeTitle(value = "") {
  return String(value).replace(/\s+/g, " ").trim().slice(0, 42) || "OpenClaw 生成结果";
}

function normalizeTaskQuestion(value = "") {
  return String(value).replace(/\s+/g, "").replace(/[，。,.!?！？]/g, "").toLowerCase();
}

function writePptx(filePath, { title, slides }) {
  const files = {
    "[Content_Types].xml": contentTypesXml(slides.length),
    "_rels/.rels": rootRelsXml(),
    "ppt/presentation.xml": presentationXml(slides.length),
    "ppt/_rels/presentation.xml.rels": presentationRelsXml(slides.length),
    ...Object.fromEntries(slides.map((slide, index) => [`ppt/slides/slide${index + 1}.xml`, slideXml(slide, index === 0 ? title : slide.title)])),
  };
  fs.writeFileSync(filePath, createZip(files));
}

function contentTypesXml(slideCount) {
  const slideOverrides = Array.from({ length: slideCount }, (_, index) =>
    `<Override PartName="/ppt/slides/slide${index + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>`).join("");
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/>
  ${slideOverrides}
</Types>`;
}

function rootRelsXml() {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="ppt/presentation.xml"/>
</Relationships>`;
}

function presentationXml(slideCount) {
  const ids = Array.from({ length: slideCount }, (_, index) =>
    `<p:sldId id="${256 + index}" r:id="rId${index + 1}"/>`).join("");
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:presentation xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:sldMasterIdLst/>
  <p:sldIdLst>${ids}</p:sldIdLst>
  <p:sldSz cx="12192000" cy="6858000" type="wide"/>
  <p:notesSz cx="6858000" cy="9144000"/>
</p:presentation>`;
}

function presentationRelsXml(slideCount) {
  const rels = Array.from({ length: slideCount }, (_, index) =>
    `<Relationship Id="rId${index + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide${index + 1}.xml"/>`).join("");
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${rels}</Relationships>`;
}

function slideXml(slide, fallbackTitle) {
  const body = slide.bullets.slice(0, 7).map((item) => `<a:p><a:r><a:rPr lang="zh-CN" sz="2200"/><a:t>${xmlEscape(item)}</a:t></a:r></a:p>`).join("");
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:cSld>
    <p:spTree>
      <p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>
      <p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>
      <p:sp>
        <p:nvSpPr><p:cNvPr id="2" name="Title"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr>
        <p:spPr><a:xfrm><a:off x="685800" y="457200"/><a:ext cx="10668000" cy="900000"/></a:xfrm></p:spPr>
        <p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr lang="zh-CN" sz="3600" b="1"/><a:t>${xmlEscape(slide.title || fallbackTitle)}</a:t></a:r></a:p></p:txBody>
      </p:sp>
      <p:sp>
        <p:nvSpPr><p:cNvPr id="3" name="Body"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr>
        <p:spPr><a:xfrm><a:off x="914400" y="1650000"/><a:ext cx="10300000" cy="4300000"/></a:xfrm></p:spPr>
        <p:txBody><a:bodyPr/><a:lstStyle/>${body}</p:txBody>
      </p:sp>
    </p:spTree>
  </p:cSld>
  <p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr>
</p:sld>`;
}

function createZip(fileMap) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;
  for (const [name, content] of Object.entries(fileMap)) {
    const nameBuffer = Buffer.from(name);
    const data = Buffer.from(content);
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(0, 8);
    local.writeUInt16LE(0, 10);
    local.writeUInt16LE(0, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuffer.length, 26);
    local.writeUInt16LE(0, 28);
    localParts.push(local, nameBuffer, data);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(0, 10);
    central.writeUInt16LE(0, 12);
    central.writeUInt16LE(0, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBuffer.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE(0, 38);
    central.writeUInt32LE(offset, 42);
    centralParts.push(central, nameBuffer);
    offset += local.length + nameBuffer.length + data.length;
  }
  const centralSize = centralParts.reduce((sum, part) => sum + part.length, 0);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(0, 4);
  end.writeUInt16LE(0, 6);
  end.writeUInt16LE(Object.keys(fileMap).length, 8);
  end.writeUInt16LE(Object.keys(fileMap).length, 10);
  end.writeUInt32LE(centralSize, 12);
  end.writeUInt32LE(offset, 16);
  end.writeUInt16LE(0, 20);
  return Buffer.concat([...localParts, ...centralParts, end]);
}

function crc32(buffer) {
  let crc = 0xffffffff;
  for (const byte of buffer) crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

const CRC_TABLE = Array.from({ length: 256 }, (_, index) => {
  let value = index;
  for (let bit = 0; bit < 8; bit += 1) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
  return value >>> 0;
});

function xmlEscape(value) {
  return String(value ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function xmlUnescape(value) {
  return String(value ?? "")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, "\"")
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
}

function escapeHtml(value) {
  return xmlEscape(value).replace(/'/g, "&#039;");
}
