/**
 * Line and word diffs for the Changes tab. Agents write prose one sentence per line, so a line
 * diff reads as "which sentences changed", and the word diff inside a changed line shows the
 * edit itself.
 */

export type DiffOp = 'equal' | 'insert' | 'delete';

export interface DiffLine {
  op: DiffOp;
  text: string;
  /** 1-based line numbers in the old and new file; null on the side the line is absent from. */
  oldNo: number | null;
  newNo: number | null;
  /** Word-level parts, set on changed lines that pair with a similar line on the other side. */
  parts?: Array<{ text: string; changed: boolean }>;
}

export interface DiffHunk {
  lines: DiffLine[];
  /** Unchanged lines hidden before this hunk. */
  skippedBefore: number;
}

/** Myers' O(ND) shortest edit script over two token arrays. */
function editScript<T>(a: T[], b: T[]): Array<{ op: DiffOp; aIndex: number; bIndex: number }> {
  const n = a.length;
  const m = b.length;
  const max = n + m;
  const offset = max + 1;
  const v = new Int32Array(2 * max + 3);
  const trace: Int32Array[] = [];
  outer: for (let d = 0; d <= max; d++) {
    trace.push(v.slice());
    for (let k = -d; k <= d; k += 2) {
      let x =
        k === -d || (k !== d && v[offset + k - 1]! < v[offset + k + 1]!) ? v[offset + k + 1]! : v[offset + k - 1]! + 1;
      let y = x - k;
      while (x < n && y < m && a[x] === b[y]) {
        x++;
        y++;
      }
      v[offset + k] = x;
      if (x >= n && y >= m) break outer;
    }
  }

  const ops: Array<{ op: DiffOp; aIndex: number; bIndex: number }> = [];
  let x = n;
  let y = m;
  for (let d = trace.length - 1; d >= 0; d--) {
    const vd = trace[d]!;
    const k = x - y;
    const prevK = k === -d || (k !== d && vd[offset + k - 1]! < vd[offset + k + 1]!) ? k + 1 : k - 1;
    const prevX = vd[offset + prevK]!;
    const prevY = prevX - prevK;
    while (x > prevX && y > prevY) {
      ops.push({ op: 'equal', aIndex: --x, bIndex: --y });
    }
    if (d > 0) {
      if (x === prevX) ops.push({ op: 'insert', aIndex: x, bIndex: --y });
      else ops.push({ op: 'delete', aIndex: --x, bIndex: y });
    }
  }
  return ops.reverse();
}

function splitLines(text: string): string[] {
  if (text === '') return [];
  const lines = text.split('\n');
  if (lines[lines.length - 1] === '') lines.pop();
  return lines;
}

const WORD_RE = /\s+|[\p{L}\p{N}_]+|[^\s\p{L}\p{N}_]/gu;

function wordParts(from: string, to: string): { before: DiffLine['parts']; after: DiffLine['parts'] } | null {
  const a = from.match(WORD_RE) ?? [];
  const b = to.match(WORD_RE) ?? [];
  if (a.length * b.length > 250_000) return null;
  const ops = editScript(a, b);
  const unchanged = ops.filter((o) => o.op === 'equal' && a[o.aIndex]!.trim()).length;
  const words = Math.max(a.filter((t) => t.trim()).length, b.filter((t) => t.trim()).length, 1);
  // Lines that share little are a replacement, not an edit: highlighting every word is noise.
  if (unchanged / words < 0.4) return null;
  const before: Array<{ text: string; changed: boolean }> = [];
  const after: Array<{ text: string; changed: boolean }> = [];
  const push = (list: typeof before, text: string, changed: boolean) => {
    const last = list[list.length - 1];
    if (last && last.changed === changed) last.text += text;
    else list.push({ text, changed });
  };
  for (const o of ops) {
    if (o.op === 'equal') {
      push(before, a[o.aIndex]!, false);
      push(after, b[o.bIndex]!, false);
    } else if (o.op === 'delete') {
      push(before, a[o.aIndex]!, true);
    } else {
      push(after, b[o.bIndex]!, true);
    }
  }
  return { before, after };
}

/** Every line of both versions, in order, with word-level detail on edited lines. */
export function diffLines(before: string, after: string): DiffLine[] {
  const a = splitLines(before);
  const b = splitLines(after);
  const lines: DiffLine[] = editScript(a, b).map((o) =>
    o.op === 'equal'
      ? { op: 'equal', text: a[o.aIndex]!, oldNo: o.aIndex + 1, newNo: o.bIndex + 1 }
      : o.op === 'delete'
        ? { op: 'delete', text: a[o.aIndex]!, oldNo: o.aIndex + 1, newNo: null }
        : { op: 'insert', text: b[o.bIndex]!, oldNo: null, newNo: o.bIndex + 1 },
  );

  // Pair each run of deletions with the insertions that follow it, line by line.
  for (let i = 0; i < lines.length; ) {
    if (lines[i]!.op !== 'delete') {
      i++;
      continue;
    }
    let delEnd = i;
    while (delEnd < lines.length && lines[delEnd]!.op === 'delete') delEnd++;
    let insEnd = delEnd;
    while (insEnd < lines.length && lines[insEnd]!.op === 'insert') insEnd++;
    const pairs = Math.min(delEnd - i, insEnd - delEnd);
    for (let p = 0; p < pairs; p++) {
      const del = lines[i + p]!;
      const ins = lines[delEnd + p]!;
      const parts = wordParts(del.text, ins.text);
      if (parts) {
        del.parts = parts.before;
        ins.parts = parts.after;
      }
    }
    i = insEnd;
  }
  return lines;
}

/** Groups changed lines with `context` unchanged lines around them. */
export function toHunks(lines: DiffLine[], context = 3): DiffHunk[] {
  const keep = new Array<boolean>(lines.length).fill(false);
  lines.forEach((line, i) => {
    if (line.op === 'equal') return;
    for (let j = Math.max(0, i - context); j <= Math.min(lines.length - 1, i + context); j++) keep[j] = true;
  });
  const hunks: DiffHunk[] = [];
  let skipped = 0;
  let current: DiffHunk | null = null;
  lines.forEach((line, i) => {
    if (!keep[i]) {
      skipped++;
      current = null;
      return;
    }
    if (!current) {
      current = { lines: [], skippedBefore: skipped };
      hunks.push(current);
      skipped = 0;
    }
    current.lines.push(line);
  });
  return hunks;
}

export function diffStats(lines: DiffLine[]): { added: number; removed: number } {
  let added = 0;
  let removed = 0;
  for (const l of lines) {
    if (l.op === 'insert') added++;
    else if (l.op === 'delete') removed++;
  }
  return { added, removed };
}
