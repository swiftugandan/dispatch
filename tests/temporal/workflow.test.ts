import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { buildTaskWorkflowId } from '@dispatch/runtime';
import { isTransientAgentError } from '@dispatch/worker';
import {
  AgentTaskWorkflow,
  approvalSignal,
  runStateQuery,
  steerSignal,
} from '@dispatch/workflows';

describe('@dispatch/workflows & @dispatch/worker Temporal contract tests', () => {
  it('classifies transient vs permanent Temporal activity errors accurately', () => {
    assert.equal(isTransientAgentError(new Error('ECONNRESET while calling Ollama')), true);
    assert.equal(isTransientAgentError(new Error('HTTP 503 Service Unavailable')), true);
    assert.equal(
      isTransientAgentError(Object.assign(new Error('rate limit'), { status: 429 })),
      true,
    );
    assert.equal(isTransientAgentError(new Error('Invalid API key provided')), false);
    assert.equal(
      isTransientAgentError(Object.assign(new Error('Unauthorized'), { status: 401 })),
      false,
    );
    assert.equal(isTransientAgentError(new Error('MCP_CREDENTIAL_KEY must be configured')), false);
  });

  it('builds deterministic tenant-scoped Temporal workflow IDs and exports pure workflow symbols', () => {
    const wfA = buildTaskWorkflowId('owner-alpha', 'task_123');
    const wfB = buildTaskWorkflowId('owner-alpha', 'task_123');
    const wfOtherTenant = buildTaskWorkflowId('owner-beta', 'task_123');

    assert.equal(wfA, wfB);
    assert.notEqual(wfA, wfOtherTenant);
    assert.equal(typeof AgentTaskWorkflow, 'function');
    assert.equal(approvalSignal.name, 'approvalSignal');
    assert.equal(steerSignal.name, 'steerSignal');
    assert.equal(runStateQuery.name, 'runStateQuery');
  });

  it('keeps packages/workflows/src/workflows.ts deterministic with zero Node I/O imports', () => {
    const wfSourcePath = path.resolve(process.cwd(), 'packages/workflows/src/workflows.ts');
    const src = fs.readFileSync(wfSourcePath, 'utf8');

    const forbiddenModules = [
      'node:fs',
      "'fs'",
      '"fs"',
      'node:crypto',
      "'crypto'",
      '"crypto"',
      'node:http',
      "'http'",
      '@dispatch/db',
      '@dispatch/platform',
      '@dispatch/runtime',
    ];
    for (const mod of forbiddenModules) {
      assert.equal(
        src.includes(mod),
        false,
        `Deterministic workflow file must never import ${mod}`,
      );
    }

    // Verify destructive risk class always forces one-shot rather than turn-wide approval
    assert.ok(src.includes("decision.action === 'approve_turn' && pending.riskClass !== 'destructive'"));
    assert.ok(src.includes('CancellationScope.nonCancellable'));
  });
});
