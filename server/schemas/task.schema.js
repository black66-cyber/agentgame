export function requireQuestion(body) {
  if (!body.question || !String(body.question).trim()) throw new Error("question is required");
  return String(body.question);
}

export function requirePlanText(body) {
  if (!body.plan_text || !String(body.plan_text).trim()) throw new Error("plan_text is required");
  return String(body.plan_text);
}

