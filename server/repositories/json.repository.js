import fs from "node:fs";
import path from "node:path";

const collections = [
  "tasks",
  "subtasks",
  "skills",
  "skill_snapshots",
  "executions",
  "traces",
  "feedback",
  "final_evaluations",
  "plan_revisions",
  "skill_upgrade_events",
  "skill_failure_pool",
  "artifacts",
];

export class JsonRepository {
  constructor(dataDir) {
    this.dataDir = dataDir;
    fs.mkdirSync(this.dataDir, { recursive: true });
    for (const collection of collections) {
      const file = this.file(collection);
      if (!fs.existsSync(file)) fs.writeFileSync(file, "[]\n");
    }
  }

  file(collection) {
    if (!collections.includes(collection)) throw new Error(`Unknown collection: ${collection}`);
    return path.join(this.dataDir, `${collection}.json`);
  }

  list(collection) {
    return JSON.parse(fs.readFileSync(this.file(collection), "utf8"));
  }

  allBy(collection, field, value) {
    return this.list(collection).filter((item) => item[field] === value);
  }

  get(collection, id) {
    return this.list(collection).find((item) => item.id === id) || null;
  }

  upsert(collection, item) {
    const items = this.list(collection);
    const index = items.findIndex((current) => current.id === item.id);
    if (index >= 0) items[index] = item;
    else items.push(item);
    this.write(collection, items);
    return item;
  }

  update(collection, id, patch) {
    const current = this.get(collection, id);
    if (!current) throw new Error(`${collection}:${id} not found`);
    return this.upsert(collection, { ...current, ...patch });
  }

  write(collection, items) {
    fs.writeFileSync(this.file(collection), `${JSON.stringify(items, null, 2)}\n`);
  }
}
