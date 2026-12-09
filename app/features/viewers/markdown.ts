import DOMPurify from 'dompurify';
import katex from 'katex';
import { Lexer, Marked, Tokenizer, type Token, type Tokens } from 'marked';
import { escapeHtml, highlightCode } from './highlight';

interface MathExpression {
  tex: string;
  display: boolean;
}

interface MathToken extends Tokens.Generic, MathExpression {
  type: 'chatfgmMath';
}

const DISPLAY_MATH = /^(?:\$\$([\s\S]+?)\$\$|\\\[([\s\S]+?)\\\])/;
const INLINE_MATH = /^(?:\$(?!\s)([^\n$]*?[^\s$])\$(?!\d)|\\\(((?:\\(?![()])[^\r\n]|[^\\\r\n])+?)\\\))/;
const MATH_START = /\$|\\(?:\[|\()/;
const TABLE_CELL_SEPARATOR = /(?<=(?:^|[^\\])(?:\\\\)*)\|/;

function tokenizeMath(source: string): MathToken | undefined {
  const display = DISPLAY_MATH.exec(source);
  if (display) {
    return {
      type: 'chatfgmMath',
      raw: display[0],
      tex: display[1] ?? display[2],
      display: true,
    };
  }
  const inline = INLINE_MATH.exec(source);
  if (inline) {
    return { type: 'chatfgmMath', raw: inline[0], tex: inline[1] ?? inline[2], display: false };
  }
}

function isLiteralAt(tokens: Token[], offset: number): boolean {
  for (const token of tokens) {
    if (offset >= token.raw.length) {
      offset -= token.raw.length;
      continue;
    }
    if (token.type === 'link' || token.type === 'image' ||
        token.type === 'html' || token.type === 'codespan') return true;
    if ((token.type === 'em' || token.type === 'strong' || token.type === 'del') && token.tokens) {
      const innerOffset = offset - token.raw.indexOf(token.text);
      if (innerOffset >= 0) return isLiteralAt(token.tokens, innerOffset);
    }
    break;
  }
  return false;
}

function closesInLiteral(lexer: Lexer, source: string, length: number): boolean {
  if (!/\[|<|\x60|https?:\/\/|ftp:\/\/|www\./i.test(source.slice(0, length))) return false;

  // A stray opening dollar in prose must not use a dollar inside a later
  // link or code token as its closing delimiter.
  const plainLexer = new Lexer({ gfm: true, breaks: false });
  plainLexer.tokens.links = lexer.tokens.links;
  return isLiteralAt(plainLexer.inlineTokens(source), length - 1);
}

function tokenizeInlineMath(lexer: Lexer, source: string): MathToken | undefined {
  // Marked consumes destinations, HTML attributes and code as part of their
  // containing tokens, and lexes link labels as inline content.
  if (lexer.state.inRawBlock) return;
  const formula = tokenizeMath(source);
  if (formula && !closesInLiteral(lexer, source, formula.raw.length)) return formula;
}

function closesAtNextCellFormula(lexer: Lexer, source: string, formula: MathToken): boolean {
  if (formula.display || !formula.raw.startsWith('$')) return false;
  const pieces = formula.tex.split(TABLE_CELL_SEPARATOR);
  if (pieces.length !== 2 || !pieces[0] || pieces[1] !== '') return false;

  // A candidate ending in a single unescaped pipe may have borrowed the
  // opening dollar from the next cell. Prefer the complete formula there.
  const nextSource = source.slice(formula.raw.length - 1);
  const nextFormula = tokenizeInlineMath(lexer, nextSource);
  if (!nextFormula) return false;

  // Between two formulas, the closing dollar, column pipe and opening dollar
  // can also look like $|$. Keep the first formula in that case.
  return nextFormula.tex !== '|' || !tokenizeInlineMath(lexer, nextSource.slice(nextFormula.raw.length - 1));
}

function mapInlineMath(tokens: Token[], mapFormula: (raw: string) => string): string {
  return tokens.map((token) => {
    if (token.type === 'chatfgmMath') return mapFormula(token.raw);
    if ((token.type === 'em' || token.type === 'strong' || token.type === 'del' || token.type === 'link')
      && token.tokens) {
      const start = token.raw.indexOf(token.text);
      if (start >= 0) {
        const end = start + token.text.length;
        return token.raw.slice(0, start) + mapInlineMath(token.tokens, mapFormula) + token.raw.slice(end);
      }
    }
    return token.raw;
  }).join('');
}

function protectTableRowPipes(row: string, lexer: Lexer, marker: string): string {
  const formulas: string[] = [];
  const formulaMarker = `${marker}-formula`;
  const protectPipes = (raw: string) => raw.replaceAll('|', marker);

  // Honor complete formulas within cells first. An unmatched dollar in a
  // previous cell must not use the next cell's opening dollar as its closer.
  const preliminary = row.split(TABLE_CELL_SEPARATOR).map((cell) => {
    if (!MATH_START.test(cell)) return cell;
    lexer.state.inRawBlock = false;
    lexer.state.inLink = false;
    const protectedCell = mapInlineMath(lexer.inlineTokens(cell), (raw) => {
      const index = formulas.push(protectPipes(raw)) - 1;
      return `${formulaMarker}${index}-end`;
    });
    return protectedCell.includes('$') ? cell : protectedCell;
  }).join('|');

  lexer.state.inRawBlock = false;
  lexer.state.inLink = false;
  return mapInlineMath(lexer.inlineTokens(preliminary), protectPipes)
    .replace(new RegExp(`${formulaMarker}(\\d+)-end`, 'g'), (match, index: string) => formulas[Number(index)] ?? match);
}

function tokenizeMathTable(tokenizer: Tokenizer, source: string, marker: string): Tokens.Table | false | undefined {
  const tableSource = tokenizer.rules.block.table.exec(source)?.[0];
  if (!tableSource || !MATH_START.test(tableSource)) return false;

  const rowTokenizer = new Tokenizer();
  // Before GFM splits cells, a bare URL could otherwise swallow the next cell.
  rowTokenizer.url = function (src) {
    const pipe = src.indexOf('|');
    return Tokenizer.prototype.url.call(this, pipe === -1 ? src : src.slice(0, pipe));
  };
  const { extensions } = tokenizer.options;
  const rowLexer = new Lexer({
    ...tokenizer.options,
    tokenizer: rowTokenizer,
    extensions: extensions && {
      ...extensions,
      inline: [function (src) {
        const formula = tokenizeInlineMath(this.lexer, src);
        if (formula && !closesAtNextCellFormula(this.lexer, src, formula)) return formula;
      }],
    },
  });
  rowLexer.tokens.links = tokenizer.lexer.tokens.links;

  const protectedSource = tableSource.split('\n').map((row, index) => {
    // The alignment row has no inline content.
    if (index === 1 || !row.includes('|') || !MATH_START.test(row)) return row;
    return protectTableRowPipes(row, rowLexer, marker);
  }).join('\n');
  if (protectedSource === tableSource) return false;

  // Use the regular GFM splitter and restore the exact TeX before the queued
  // cell content is parsed. In particular, GFM must not strip \ from \|.
  const queue = tokenizer.lexer.inlineQueue;
  const firstCell = queue.length;
  const table = Tokenizer.prototype.table.call(tokenizer, protectedSource + source.slice(tableSource.length));
  if (!table) return;
  table.raw = table.raw.replaceAll(marker, '|');
  for (const cell of [...table.header, ...table.rows.flat()]) {
    cell.text = cell.text.replaceAll(marker, '|');
  }
  for (const cell of queue.slice(firstCell)) {
    cell.src = cell.src.replaceAll(marker, '|');
  }
  return table;
}

function renderMathExpression(expression: MathExpression): string {
  const className = expression.display ? 'md-math-block' : 'md-math-inline';
  try {
    const html = katex.renderToString(expression.tex, {
      displayMode: expression.display,
      throwOnError: false,
      strict: 'ignore',
      trust: false,
      output: 'htmlAndMathml',
    });
    return `<span class="${className}">${html}</span>`;
  } catch {
    const fence = expression.display ? '$$' : '$';
    return `<code>${escapeHtml(`${fence}${expression.tex}${fence}`)}</code>`;
  }
}

function isExternalImageSource(src: string): boolean {
  return /^(?:https?:|data:image\/|blob:)/i.test(src);
}

function isDisallowedImageSource(src: string): boolean {
  return (
    src.length === 0 ||
    src.startsWith('//') ||
    /^file:/i.test(src) ||
    /^[a-zA-Z]:[\\/]/.test(src) ||
    src.startsWith('/') ||
    src.startsWith('\\')
  );
}

function prepareImages(container: HTMLElement) {
  container.querySelectorAll('img').forEach((image) => {
    const src = image.getAttribute('src')?.trim() ?? '';
    image.setAttribute('loading', 'lazy');
    if (isExternalImageSource(src)) {
      image.setAttribute('referrerpolicy', 'no-referrer');
      return;
    }
    image.removeAttribute('src');
    if (isDisallowedImageSource(src)) {
      image.setAttribute('data-image-error', '资源路径无效');
      return;
    }
    image.setAttribute('data-chatfgm-src', src);
    image.classList.add('md-local-image');
    image.setAttribute('data-image-state', 'pending');
  });
}

function prepareCodeBlocks(container: HTMLElement) {
  container.querySelectorAll('pre > code').forEach((code) => {
    const className = code.getAttribute('class') ?? '';
    const language = /language-([a-z0-9_-]+)/i.exec(className)?.[1];
    if (!language) return;
    const source = code.textContent ?? '';
    code.innerHTML = highlightCode(source, language.toLowerCase());
    code.classList.add('hljs');
    code.setAttribute('data-language', language.toLowerCase());
  });
}

export interface RenderMarkdownResult {
  html: string;
  expressions: number;
}

export function renderMarkdown(source: string): RenderMarkdownResult {
  const expressions: MathExpression[] = [];
  const lowerSource = source.toLowerCase();
  let markerAttribute = 'data-chatfgm-math';
  while (lowerSource.includes(markerAttribute)) markerAttribute += '-';
  const tablePipeMarker = `${markerAttribute}-pipe`;
  const markdown = new Marked({
    gfm: true,
    breaks: false,
    tokenizer: {
      table(src) {
        return tokenizeMathTable(this, src, tablePipeMarker);
      },
    },
    extensions: [
      {
        name: 'chatfgmMath',
        level: 'inline',
        start(src) {
          return src.search(MATH_START);
        },
        tokenizer(src) {
          return tokenizeInlineMath(this.lexer, src);
        },
        renderer(token) {
          const index = expressions.push(token as MathToken) - 1;
          return `<span ${markerAttribute}="${index}"></span>`;
        },
      },
      {
        name: 'chatfgmMathBlock',
        level: 'block',
        tokenizer(src) {
          const indent = /^ {0,3}/.exec(src)![0];
          const content = src.slice(indent.length);
          const formula = tokenizeMath(content);
          if (!formula?.display || closesInLiteral(this.lexer, content, formula.raw.length)) return;
          const end = /^[ \t]*(?:\n|$)/.exec(src.slice(indent.length + formula.raw.length));
          if (!end) return;
          return {
            ...formula,
            raw: indent + formula.raw + end[0],
            type: 'paragraph',
            tokens: [formula],
          };
        },
      },
    ],
    walkTokens(token) {
      if (token.type !== 'image') return;
      // Image labels supply alt text, so math there also stays literal.
      markdown.walkTokens((token as Tokens.Image).tokens, (labelToken) => {
        if (labelToken.type === 'chatfgmMath') {
          Object.assign(labelToken, { type: 'text', text: labelToken.raw });
        }
      });
    },
  });
  const parsed = markdown.parse(source) as string;
  const safeHtml = DOMPurify.sanitize(parsed, {
    USE_PROFILES: { html: true },
  });

  const template = document.createElement('template');
  template.innerHTML = safeHtml;
  for (const marker of template.content.querySelectorAll(`span[${markerAttribute}]`)) {
    const index = marker.getAttribute(markerAttribute);
    const expression = expressions[Number(index)];
    if (!expression) continue;
    const formula = document.createElement('template');
    formula.innerHTML = renderMathExpression(expression);
    marker.replaceWith(formula.content);
  }
  prepareImages(template.content as unknown as HTMLElement);
  prepareCodeBlocks(template.content as unknown as HTMLElement);
  return {
    html: template.innerHTML,
    expressions: expressions.length,
  };
}

export function decorateMarkdownDocument(
  container: HTMLElement,
  openLinksInNewWindow = false,
) {
  container.querySelectorAll('table').forEach((table) => {
    if (table.parentElement?.classList.contains('md-table-scroll')) return;
    const wrapper = document.createElement('div');
    wrapper.className = 'md-table-scroll';
    table.parentNode?.insertBefore(wrapper, table);
    wrapper.appendChild(table);
  });

  if (openLinksInNewWindow) {
    container.querySelectorAll('a').forEach((link) => {
      link.setAttribute('target', '_blank');
      link.setAttribute('rel', 'noreferrer noopener');
    });
  }
}

function headingSlug(text: string): string {
  return text.trim().toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}\s_-]/gu, '')
    .replace(/\s+/g, '-');
}

export function prepareMarkdownAnchors(article: HTMLElement) {
  const ids = new Set(Array.from(article.querySelectorAll('[id]'), (node) => node.id));
  const suffixes = new Map<string, number>();
  for (const heading of article.querySelectorAll('h1, h2, h3, h4, h5, h6')) {
    if (heading.id) continue;
    const base = headingSlug(heading.textContent ?? '');
    if (!base) continue;
    let id = base;
    let suffix = suffixes.get(base) ?? 1;
    while (ids.has(id)) id = `${base}-${suffix++}`;
    suffixes.set(base, suffix);
    ids.add(id);
    heading.id = id;
  }

  // Sanitized links whose href was removed still give feedback when used.
  for (const link of article.querySelectorAll('a:not([href]):not([id]):not([name])')) {
    link.setAttribute('role', 'link');
    link.setAttribute('tabindex', '0');
  }
}

export function findMarkdownAnchor(article: HTMLElement, fragment: string): Element | undefined {
  const anchors = Array.from(article.querySelectorAll('[id], a[name]'));
  const slug = headingSlug(fragment);
  return anchors.find((node) => node.id === fragment || node.getAttribute('name') === fragment)
    ?? anchors.find((node) => node.id && node.id === slug);
}
