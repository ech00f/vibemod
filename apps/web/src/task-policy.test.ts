import assert from "node:assert/strict";
import test from "node:test";
import {
  actionReason,
  canMessage,
  criteriaError,
  parseCriteria,
} from "./task-policy.ts";
import type { Task, TaskAction, TaskStatus } from "./types.ts";

const task: Task = {
  id: "2f38d5d0-67f0-4877-8f7e-8bf4472b3adb",
  project_id: "3f38d5d0-67f0-4877-8f7e-8bf4472b3adb",
  title: "Настроить HUD",
  request: "Показывать здоровье",
  status: "draft",
  version: 1,
  acceptance_criteria: ["HUD виден в client realm"],
  budget: {
    token_limit: 100000,
    wall_time_seconds: 3600,
    max_parallel_agents: 1,
  },
  created_at: "2026-12-06T20:00:00Z",
  updated_at: "2026-12-06T20:00:00Z",
};

test("criteria trim whitespace and discard empty lines", () => {
  assert.deepEqual(parseCriteria("  HUD виден\r\n \nОшибок Lua нет  \n"), [
    "HUD виден",
    "Ошибок Lua нет",
  ]);
  assert.deepEqual(parseCriteria(" \n\t"), []);
});

test("queue requires meaningful request and criterion", () => {
  assert.equal(actionReason(task, "queue"), null);
  assert.ok(actionReason({ ...task, request: "  " }, "queue"));
  assert.ok(actionReason({ ...task, acceptance_criteria: [] }, "queue"));
  assert.ok(actionReason({ ...task, acceptance_criteria: ["\t"] }, "queue"));
});

test("archived task allows no lifecycle mutation", () => {
  for (const action of [
    "clarify",
    "queue",
    "pause",
    "resume",
    "cancel",
    "archive",
  ] as TaskAction[]) {
    assert.ok(actionReason({ ...task, status: "archived" }, action));
  }
});

test("resume is possible only after pause", () => {
  assert.equal(actionReason({ ...task, status: "paused" }, "resume"), null);
  for (const status of [
    "draft",
    "clarifying",
    "queued",
    "running",
    "completed",
    "cancelled",
  ] as TaskStatus[]) {
    assert.ok(actionReason({ ...task, status }, "resume"));
  }
});

test("draft can pause without pretending to run, accepted cannot archive", () => {
  assert.equal(actionReason(task, "pause"), null);
  assert.ok(actionReason({ ...task, status: "accepted" }, "archive"));
  assert.equal(actionReason({ ...task, status: "cancelled" }, "archive"), null);
});

test("criteria form respects server count and text limits", () => {
  assert.equal(criteriaError(["Короткий критерий"]), null);
  assert.ok(criteriaError(Array.from({ length: 51 }, () => "Критерий")));
  assert.ok(criteriaError(["а".repeat(2001)]));
});

test("terminal conversation stays read-only", () => {
  for (const status of [
    "archived",
    "completed",
    "cancelled",
    "accepted",
  ] as TaskStatus[])
    assert.equal(canMessage(status), false);
  assert.equal(canMessage("draft"), true);
  assert.equal(canMessage("paused"), true);
});
