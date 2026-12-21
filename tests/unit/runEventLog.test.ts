import assert from 'node:assert/strict';
import test from 'node:test';
import { describeRunEventForLog } from '@dispatch/contracts';

test('tool_start events become tool log entries attributed to the actor', () => {
  const entry = describeRunEventForLog('devon', {
    type: 'tool_start',
    name: 'write_file',
    input: { path: 'a.ts', content: 'abc' },
  });
  assert.deepEqual(entry, {
    actorId: 'devon',
    kind: 'tool',
    title: 'Writing a.ts',
    detail: 'Saved a.ts (3 chars)',
  });
});

test('failed MCP calls are logged as errors and steering is attributed to Elena', () => {
  const mcp = describeRunEventForLog('sora', {
    type: 'mcp_tool',
    connectorName: 'Docs',
    toolName: 'search',
    outcome: 'denied',
    durationMs: 12,
  });
  assert.equal(mcp?.kind, 'error');
  assert.equal(mcp?.title, 'Docs: search');
  assert.equal(describeRunEventForLog('sora', { type: 'steered', text: 'focus' })?.actorId, 'elena');
});

test('events that are not activity (text, status, done) produce no entry', () => {
  for (const type of ['text_delta', 'status', 'done', 'tool_end']) {
    assert.equal(describeRunEventForLog('sora', { type }), null);
  }
});
