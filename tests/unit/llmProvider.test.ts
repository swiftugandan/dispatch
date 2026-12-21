import assert from 'node:assert/strict';
import test from 'node:test';
import { adaptOpenAiChatBody } from '@dispatch/runtime';

test('GPT-5 and o-series requests use max_completion_tokens and drop sampling params', () => {
  const out = JSON.parse(
    adaptOpenAiChatBody(
      JSON.stringify({ model: 'gpt-5.6-luna', max_tokens: 800, temperature: 0.2, top_p: 0.9, messages: [] }),
    ),
  );
  assert.equal(out.max_completion_tokens, 800);
  assert.equal('max_tokens' in out, false);
  assert.equal('temperature' in out, false);
  assert.equal('top_p' in out, false);
});

test('other models and non-JSON bodies pass through untouched', () => {
  const body = JSON.stringify({ model: 'qwen3.8:27b-mlx', max_tokens: 800, temperature: 0.2 });
  assert.equal(adaptOpenAiChatBody(body), body);
  assert.equal(adaptOpenAiChatBody('not json'), 'not json');
});

test('Azure content-filter-only stream chunks are dropped, content and usage chunks are kept', async () => {
  const { isEmptyOpenAiStreamEvent } = await import('@dispatch/runtime');
  const filterOnly = 'data: {"choices":[],"id":"","prompt_filter_results":[{"prompt_index":0}]}';
  const content = 'data: {"choices":[{"delta":{"content":"Hi"}}]}';
  const usage = 'data: {"choices":[],"usage":{"prompt_tokens":3,"completion_tokens":2}}';
  assert.equal(isEmptyOpenAiStreamEvent(filterOnly), true);
  assert.equal(isEmptyOpenAiStreamEvent(content), false);
  assert.equal(isEmptyOpenAiStreamEvent(usage), false);
  assert.equal(isEmptyOpenAiStreamEvent('data: [DONE]'), false);
});
