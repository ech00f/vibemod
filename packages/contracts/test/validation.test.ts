import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseBudget, parseCreateTask, parseCreateProject, parsePostMessage, parseTaskAction, parseLimit, parseAfter, ValidationError } from '../src/index.js';
const project_id = 'e1d4a464-f790-4a23-a4b9-779b3e44bce0';
test('strict input validation rejects invalid budgets, foreign fields, blank and excessive strings', () => {
  for (const value of [0, -1, 1.5, '100', null, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
    assert.throws(() => parseBudget({ token_limit: value }), ValidationError);
  }
  assert.deepEqual(parseBudget({ max_parallel_agents: 2 }), { token_limit: 100000, wall_time_seconds: 3600, max_parallel_agents: 2 });
  assert.throws(() => parseBudget({ arbitrary_command: 'exec' }), ValidationError);
  assert.throws(() => parseCreateProject({ name: '  ' }), ValidationError);
  assert.throws(() => parseCreateProject({ name: 'x'.repeat(121) }), ValidationError);
  assert.throws(() => parseCreateTask({ project_id, title: 'Task', request: '', acceptance_criteria: [' '] }), ValidationError);
  assert.throws(() => parseCreateTask({ project_id, title: 'Task', request: '', acceptance_criteria: null }), ValidationError);
  assert.throws(() => parseCreateTask({ project_id, title: 'Task', request: '', status: 'completed' }), ValidationError);
  assert.throws(() => parsePostMessage({ content: 'text', expected_version: 1, role: 'system' }), ValidationError);
  assert.throws(() => parsePostMessage({ content: 'text', expected_version: '1' }), ValidationError);
  assert.throws(() => parseTaskAction({ action: 'accepted', expected_version: 1 }), ValidationError);
  assert.throws(() => parseLimit('101'), ValidationError);
  assert.throws(() => parseAfter('-1'), ValidationError);
});
