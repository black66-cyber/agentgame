import { newId, nowIso } from "../utils/ids.js";

export function createArtifact({
  taskId,
  subtaskId = null,
  executionId = null,
  type,
  title,
  filename,
  mimeType,
  filePath,
  sizeBytes = 0,
  metadata = {},
}) {
  const id = newId("artifact");
  return {
    id,
    task_id: taskId,
    subtask_id: subtaskId,
    execution_id: executionId,
    type,
    title,
    filename,
    mime_type: mimeType,
    file_path: filePath,
    size_bytes: sizeBytes,
    download_url: `/api/artifacts/${id}/download`,
    view_url: `/api/artifacts/${id}/view`,
    metadata,
    created_at: nowIso(),
  };
}
