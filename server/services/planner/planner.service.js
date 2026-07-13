import { decomposePrompt } from "../../prompts/decompose.prompt.js";

export class PlannerService {
  constructor({ llmAdapter = null } = {}) {
    this.llmAdapter = llmAdapter;
  }

  async plan(question) {
    const clean = question.trim();
    const fallbackGoals = this.ruleBasedPlan(clean);
    if (!this.llmAdapter?.generateJson) return fallbackGoals;

    const response = await this.llmAdapter.generateJson({
      purpose: "decompose_user_task_into_subtasks",
      system: decomposePrompt,
      input: {
        user_task: clean,
        output_contract: {
          format: "strict_json",
          schema: {
            subtasks: [
              {
                name: "short game UI subtask name",
                description: "brief executable description of the subtask",
              },
            ],
          },
        },
      },
      fallback: () => ({ subtasks: fallbackGoals.map((goal) => ({ goal, reason: "rule_based_fallback" })) }),
    });

    return normalizeLlmPlan(response?.data, fallbackGoals);
  }

  ruleBasedPlan(question) {
    const clean = question.trim();
    if (isCasualMessage(clean)) return [];
    if (isPomodoroWebRequest(clean)) {
      return [
        "Define Timer Requirements: Clarify Pomodoro durations, break rules, control buttons, and completion behavior.",
        "Design Page Layout: Create a clean web layout with timer display, session status, controls, and progress feedback.",
        "Implement Timer Logic: Build start, pause, reset, work-session, and break-session state transitions.",
        "Add User Feedback: Show visual or text feedback for running, paused, completed, and break states.",
        "Verify Pomodoro Flow: Test the full work-break cycle and confirm the page behaves correctly.",
      ];
    }
    if (isWebPageRequest(clean)) {
      return [
        "Define Page Requirements: Identify the page goal, required sections, interaction behavior, and constraints.",
        "Design Page Structure: Plan the visible layout, content hierarchy, and main UI components.",
        "Implement Interactions: Build the required user actions, state changes, and input or control behavior.",
        "Apply Visual Styling: Add spacing, colors, typography, and responsive presentation for a usable page.",
        "Verify Page Behavior: Check that the page matches the request and works end to end.",
      ];
    }
    if (isPresentationRequest(clean)) {
      return [
        "Define Presentation Requirements: Clarify topic, audience, page count, style, and delivery format.",
        "Create Slide Outline: Plan slide titles, flow, and key messages for the presentation.",
        "Draft Slide Content: Write concise slide text, visual suggestions, and speaker notes where needed.",
        "Build Presentation Artifact: Generate the presentation file or structured deck content.",
        "Review Final Deck: Check completeness, consistency, and alignment with the original request.",
      ];
    }
    const parts = question
      .split(/[\n。；;]+/)
      .map((part) => part.trim().replace(/^[-*\s]+/, ""))
      .filter((part) => part.length >= 8);
    if (parts.length >= 3) return parts.slice(0, 6).map((part, index) => `Handle Request Part ${index + 1}: ${part}`);
    return [
      "Clarify Requirements: Identify the user's goal, constraints, expected output, and success criteria.",
      "Plan Solution Steps: Break the goal into concrete actions needed to produce the final result.",
      "Create Initial Result: Generate the requested deliverable using the planned approach.",
      "Review Against Request: Check whether the result satisfies the original request and constraints.",
    ];
  }

  parsePlanText(planText) {
    return planText
      .split("\n")
      .map((line) => line.trim().replace(/^[-*]\s*/, "").replace(/^\d+\.\s*/, ""))
      .filter(Boolean);
  }
}

function isPresentationRequest(question) {
  const lowered = question.toLowerCase();
  return ["ppt", "pptx", "presentation", "slides", "deck", "幻灯", "演示文稿", "汇报"].some((keyword) => lowered.includes(keyword));
}

function isPomodoroWebRequest(question) {
  const lowered = question.toLowerCase();
  return ["番茄", "pomodoro"].some((keyword) => lowered.includes(keyword)) && isWebPageRequest(question);
}

function isWebPageRequest(question) {
  const lowered = question.toLowerCase();
  return ["网页", "页面", "webpage", "website", "web page", "html", "css", "javascript", "app"].some((keyword) => lowered.includes(keyword));
}

function isCasualMessage(question) {
  const clean = question.trim().toLowerCase();
  return ["hi", "hello", "hey", "你好", "您好", "嗨", "哈喽"].includes(clean);
}

function normalizeLlmPlan(data, fallbackGoals) {
  const rawSubtasks = Array.isArray(data?.subtasks) ? data.subtasks : [];
  const goals = rawSubtasks
    .map((item) => {
      if (typeof item === "string") return item;
      if (item?.goal) return item.goal;
      const name = String(item?.name || "").trim();
      const description = String(item?.description || "").trim();
      if (name && description) return `${name}: ${description}`;
      return name || description;
    })
    .map((goal) => String(goal || "").trim())
    .filter(Boolean)
    .slice(0, 6);

  if (!goals.length) return fallbackGoals;
  return dedupeGoals(goals);
}

function dedupeGoals(goals) {
  const seen = new Set();
  const deduped = [];
  for (const goal of goals) {
    const key = goal.replace(/\s+/g, "");
    if (seen.has(key)) continue;
    seen.add(key);
    deduped.push(goal);
  }
  return deduped.length ? deduped : goals;
}
