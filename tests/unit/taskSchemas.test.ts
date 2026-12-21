import assert from 'node:assert/strict';
import test from 'node:test';
import { createTaskRequestSchema, updateTaskRequestSchema } from '@dispatch/contracts';

test('partial task updates only contain the fields that were sent', () => {
  assert.deepEqual(updateTaskRequestSchema.parse({ assigneeId: 'sora' }), { assigneeId: 'sora' });
  assert.deepEqual(updateTaskRequestSchema.parse({ liveStatus: 'Working' }), {
    liveStatus: 'Working',
  });
});

test('task creation still applies defaults', () => {
  const task = createTaskRequestSchema.parse({ title: 'Write docs' });
  assert.equal(task.column, 'backlog');
  assert.equal(task.assigneeId, 'none');
  assert.equal(task.priority, 'medium');
});
