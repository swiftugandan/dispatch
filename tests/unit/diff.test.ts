import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { diffLines, diffStats, toHunks } from '../../apps/web/src/lib/diff.ts';

const render = (before: string, after: string) =>
  diffLines(before, after).map((l) => `${l.op === 'equal' ? ' ' : l.op === 'insert' ? '+' : '-'}${l.text}`);

describe('Changes tab diff', () => {
  it('reports added, removed and unchanged lines in order with both line numbers', () => {
    const lines = diffLines('a\nb\nc\n', 'a\nc\nd\n');
    assert.deepEqual(render('a\nb\nc\n', 'a\nc\nd\n'), [' a', '-b', ' c', '+d']);
    assert.deepEqual(
      lines.map((l) => [l.oldNo, l.newNo]),
      [
        [1, 1],
        [2, null],
        [3, 2],
        [null, 3],
      ],
    );
    assert.deepEqual(diffStats(lines), { added: 1, removed: 1 });
  });

  it('handles new and deleted files', () => {
    assert.deepEqual(render('', 'one\ntwo'), ['+one', '+two']);
    assert.deepEqual(render('one\n', ''), ['-one']);
    assert.deepEqual(render('', ''), []);
  });

  it('highlights the edited words of a reworded sentence', () => {
    const [del, ins] = diffLines('The hero walks into town.\n', 'The hero runs into town.\n');
    assert.deepEqual(del!.parts, [
      { text: 'The hero ', changed: false },
      { text: 'walks', changed: true },
      { text: ' into town.', changed: false },
    ]);
    assert.deepEqual(ins!.parts?.filter((p) => p.changed).map((p) => p.text), ['runs']);
  });

  it('treats a rewritten line as a replacement without word highlights', () => {
    const [del, ins] = diffLines('Completely different words here.\n', 'Nothing alike at all, sorry.\n');
    assert.equal(del!.parts, undefined);
    assert.equal(ins!.parts, undefined);
  });

  it('keeps three lines of context around each change and counts what it hides', () => {
    const before = Array.from({ length: 20 }, (_, i) => `line ${i + 1}`).join('\n');
    const after = before.replace('line 2\n', 'line two\n').replace('line 18\n', 'line eighteen\n');
    const hunks = toHunks(diffLines(before, after));
    assert.equal(hunks.length, 2);
    assert.equal(hunks[0]!.skippedBefore, 0);
    assert.equal(hunks[1]!.skippedBefore, 9, "lines 6 to 14 are hidden");
    assert.equal(hunks[1]!.lines.at(-1)!.text, 'line 20');
  });
});
