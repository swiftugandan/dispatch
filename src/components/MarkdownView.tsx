import type { ReactNode } from 'react';

function isSafeHref(raw: string): boolean {
  try {
    const parsed = new URL(raw);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

function renderInline(text: string): ReactNode[] {
  const parts: ReactNode[] = [];
  const tokenRegex =
    /(\[[^\]]+\]\(https?:\/\/(?:[^\s()]|\([^()\s]*\))+\)|https?:\/\/(?:[^\s<>()]|\([^()\s]*\))+|\*\*[^*]+\*\*|~~[^~]+~~|`[^`]+`|\*[^*\n]+\*)/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let key = 0;

  while ((match = tokenRegex.exec(text)) !== null) {
    if (match.index > lastIndex) {
      parts.push(text.slice(lastIndex, match.index));
    }
    const token = match[0];
    if (token.startsWith('[')) {
      const linkMatch = token.match(/^\[([^\]]+)\]\((https?:\/\/(?:[^\s()]|\([^()\s]*\))+)\)$/);
      if (linkMatch && isSafeHref(linkMatch[2])) {
        parts.push(
          <a
            key={key++}
            href={linkMatch[2]}
            target="_blank"
            rel="noopener noreferrer"
            className="text-[#1D4ED8] hover:underline break-words"
          >
            {renderInline(linkMatch[1])}
          </a>,
        );
      } else {
        parts.push(token);
      }
    } else if (token.startsWith('http://') || token.startsWith('https://')) {
      const cleanUrl = token.replace(/[.,;!?]+$/, '');
      const trailing = token.slice(cleanUrl.length);
      if (isSafeHref(cleanUrl)) {
        parts.push(
          <a
            key={key++}
            href={cleanUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="text-[#1D4ED8] hover:underline break-all"
          >
            {cleanUrl}
          </a>,
        );
        if (trailing) parts.push(trailing);
      } else {
        parts.push(token);
      }
    } else if (token.startsWith('**') && token.endsWith('**')) {
      parts.push(
        <strong key={key++} className="font-semibold text-[#111318]">
          {renderInline(token.slice(2, -2))}
        </strong>,
      );
    } else if (token.startsWith('~~') && token.endsWith('~~')) {
      parts.push(
        <del key={key++} className="line-through text-[#64748B]">
          {renderInline(token.slice(2, -2))}
        </del>,
      );
    } else if (token.startsWith('`') && token.endsWith('`')) {
      parts.push(
        <code
          key={key++}
          className="font-mono text-[12px] bg-[#EEF0F3] text-[#1F2937] px-1 py-0.5 rounded"
        >
          {token.slice(1, -1)}
        </code>,
      );
    } else if (token.startsWith('*') && token.endsWith('*')) {
      parts.push(
        <em key={key++} className="italic">
          {renderInline(token.slice(1, -1))}
        </em>,
      );
    }
    lastIndex = match.index + token.length;
  }

  if (lastIndex < text.length) {
    parts.push(text.slice(lastIndex));
  }
  return parts;
}

function splitTableRow(line: string): string[] {
  return line
    .trim()
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split('|')
    .map((cell) => cell.trim());
}

function isTableSeparator(line: string): boolean {
  return /^\s*\|?(?:\s*:?-+:?\s*\|)+\s*:?-+:?\s*\|?\s*$/.test(line);
}

export function MarkdownView({ content, className = '' }: { content: string; className?: string }) {
  const lines = content.replace(/\r\n/g, '\n').split('\n');
  const blocks: ReactNode[] = [];
  let i = 0;
  let key = 0;

  while (i < lines.length) {
    const raw = lines[i];
    const trimmed = raw.trim();

    if (!trimmed) {
      i += 1;
      continue;
    }

    // Fenced code blocks
    if (trimmed.startsWith('```')) {
      const lang = trimmed.slice(3).trim().split(/\s+/)[0] ?? '';
      const codeLines: string[] = [];
      i += 1;
      while (i < lines.length && !lines[i].trim().startsWith('```')) {
        codeLines.push(lines[i]);
        i += 1;
      }
      i += 1;
      blocks.push(
        <div key={key++} className="my-2.5 rounded-lg border border-[#E2E5E9] bg-[#F3F4F6] overflow-hidden">
          {lang && (
            <div className="px-3 py-1 text-[10.5px] font-mono text-[#64748B] border-b border-[#E2E5E9] bg-[#ECEFF3]">
              {lang}
            </div>
          )}
          <pre className="font-mono text-[12px] leading-relaxed text-[#111318] p-3 overflow-x-auto">
            <code>{codeLines.join('\n')}</code>
          </pre>
        </div>,
      );
      continue;
    }

    // Markdown tables
    if (
      trimmed.includes('|') &&
      i + 1 < lines.length &&
      isTableSeparator(lines[i + 1])
    ) {
      const headers = splitTableRow(trimmed);
      i += 2;
      const bodyRows: string[][] = [];
      while (i < lines.length && lines[i].trim() !== '' && lines[i].includes('|')) {
        bodyRows.push(splitTableRow(lines[i]));
        i += 1;
      }
      blocks.push(
        <div key={key++} className="my-2.5 overflow-x-auto rounded-lg border border-[#E2E5E9]">
          <table className="w-full text-left border-collapse text-[12.5px]">
            <thead className="bg-[#F8FAFC] border-b border-[#E2E5E9]">
              <tr>
                {headers.map((cell, cIdx) => (
                  <th key={cIdx} className="px-3 py-2 font-semibold text-[#111318] whitespace-nowrap">
                    {renderInline(cell)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-[#F1F5F9]">
              {bodyRows.map((row, rIdx) => (
                <tr key={rIdx}>
                  {headers.map((_, cIdx) => (
                    <td key={cIdx} className="px-3 py-2 text-[#2B303A] align-top">
                      {renderInline(row[cIdx] ?? '')}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>,
      );
      continue;
    }

    // Semantic headings (h1..h6)
    const headingMatch = trimmed.match(/^(#{1,6})\s+(.*)$/);
    if (headingMatch) {
      const level = headingMatch[1].length;
      const text = headingMatch[2];
      const cls =
        level === 1
          ? 'text-base font-semibold text-[#111318] mt-4 mb-1.5'
          : level === 2
            ? 'text-[15px] font-semibold text-[#111318] mt-3.5 mb-1'
            : level <= 4
              ? 'text-sm font-semibold text-[#1F2937] mt-3 mb-1'
              : 'text-[13px] font-semibold text-[#334155] mt-2.5 mb-0.5';
      if (level === 1) {
        blocks.push(<h1 key={key++} className={cls}>{renderInline(text)}</h1>);
      } else if (level === 2) {
        blocks.push(<h2 key={key++} className={cls}>{renderInline(text)}</h2>);
      } else if (level === 3) {
        blocks.push(<h3 key={key++} className={cls}>{renderInline(text)}</h3>);
      } else if (level === 4) {
        blocks.push(<h4 key={key++} className={cls}>{renderInline(text)}</h4>);
      } else if (level === 5) {
        blocks.push(<h5 key={key++} className={cls}>{renderInline(text)}</h5>);
      } else {
        blocks.push(<h6 key={key++} className={cls}>{renderInline(text)}</h6>);
      }
      i += 1;
      continue;
    }

    // Blockquotes
    if (trimmed.startsWith('>')) {
      const quoteLines: string[] = [];
      while (i < lines.length && lines[i].trim().startsWith('>')) {
        quoteLines.push(lines[i].trim().replace(/^>\s?/, ''));
        i += 1;
      }
      blocks.push(
        <blockquote
          key={key++}
          className="my-2 pl-3 border-l-2 border-[#CBD5E1] text-[#475569] italic space-y-1"
        >
          {quoteLines.map((qLine, qIdx) => (
            <p key={qIdx} className="leading-relaxed">
              {renderInline(qLine)}
            </p>
          ))}
        </blockquote>,
      );
      continue;
    }

    // Unordered list (with optional task checkboxes)
    if (/^[-*]\s+/.test(trimmed)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*[-*]\s+/.test(lines[i])) {
        items.push(lines[i].trim().replace(/^[-*]\s+/, ''));
        i += 1;
      }
      blocks.push(
        <ul key={key++} className="list-disc pl-5 space-y-1 my-2 text-[#2B303A]">
          {items.map((item, idx) => {
            const checkMatch = item.match(/^\[([ xX])\]\s+(.*)$/);
            if (checkMatch) {
              const checked = checkMatch[1].toLowerCase() === 'x';
              return (
                <li key={idx} className="list-none -ml-5 flex items-start gap-2 leading-relaxed">
                  <input
                    type="checkbox"
                    checked={checked}
                    readOnly
                    aria-label={checked ? 'Completed item' : 'Incomplete item'}
                    className="mt-1 h-3.5 w-3.5 accent-[#1D4ED8] shrink-0"
                  />
                  <span className={checked ? 'line-through text-[#64748B]' : ''}>
                    {renderInline(checkMatch[2])}
                  </span>
                </li>
              );
            }
            return (
              <li key={idx} className="leading-relaxed">
                {renderInline(item)}
              </li>
            );
          })}
        </ul>,
      );
      continue;
    }

    // Ordered list
    if (/^\d+\.\s+/.test(trimmed)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
        items.push(lines[i].trim().replace(/^\d+\.\s+/, ''));
        i += 1;
      }
      blocks.push(
        <ol key={key++} className="list-decimal pl-5 space-y-1 my-2 text-[#2B303A]">
          {items.map((item, idx) => (
            <li key={idx} className="leading-relaxed">
              {renderInline(item)}
            </li>
          ))}
        </ol>,
      );
      continue;
    }

    if (trimmed === '---' || trimmed === '***') {
      blocks.push(<hr key={key++} className="my-3 border-[#E2E5E9]" />);
      i += 1;
      continue;
    }

    // Paragraphs
    const paraLines: string[] = [];
    while (
      i < lines.length &&
      lines[i].trim() !== '' &&
      !lines[i].trim().startsWith('#') &&
      !lines[i].trim().startsWith('>') &&
      !/^[-*]\s+/.test(lines[i].trim()) &&
      !lines[i].trim().startsWith('```') &&
      !/^\d+\.\s+/.test(lines[i].trim()) &&
      lines[i].trim() !== '---' &&
      lines[i].trim() !== '***' &&
      !(lines[i].includes('|') && i + 1 < lines.length && isTableSeparator(lines[i + 1]))
    ) {
      paraLines.push(lines[i].trim());
      i += 1;
    }
    blocks.push(
      <p key={key++} className="leading-relaxed text-[#2B303A] my-1.5">
        {renderInline(paraLines.join(' '))}
      </p>,
    );
  }

  return <div className={`text-[13.5px] ${className}`}>{blocks}</div>;
}
