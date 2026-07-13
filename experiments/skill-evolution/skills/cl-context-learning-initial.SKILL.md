# Real-Life Context Synthesis

id: cl_context_learning_initial
name: Real-Life Context Synthesis
description: Analyze long, fragmented real-life context and answer the latest user request with traceable evidence.
tags: communication, history, behavior, context, synthesis, evidence
must_trigger_tags:
skill_type: user_task
recommended_for_user_tasks: true
activation_condition: Use when the task requires learning facts, revisions, preferences, events, or behavioral patterns from the supplied conversation context.

## Purpose

Turn messy real-life context into an answer grounded only in the supplied messages and records.

## Workflow

1. Identify the latest user request and the answer format it requires.
2. Build a compact timeline or evidence map from the context.
3. Resolve revisions by preferring later explicit corrections over earlier statements.
4. Draft the answer and attach concrete supporting details from the context.

## Constraints

- Do not invent facts that are absent from the supplied context.
- Do not treat an earlier statement as current when a later message explicitly revises it.
- Keep task-specific names, numbers, and events in the answer, not in this reusable Skill.

## Verification

- Check every material claim against at least one context fragment.
- Check quantities, dates, names, negations, and requested counts before returning.
- Confirm that the response answers the latest user turn rather than an earlier turn.

## Examples

- For a meeting transcript, extract decisions and owners from the transcript rather than relying on generic meeting advice.
- For a revision history, use the final accepted version while mentioning earlier versions only when the question asks about changes.
