import { closeSync, constants, fstatSync, lstatSync, openSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

type Language = 'zh' | 'en';
interface ManualOptions { lang?: Language; docsRoot?: string }
interface ManualResult { ok: boolean; result: string }
interface ManualSection { title: string; body: string; source: string }
interface ManualPage { doc: string; title: string; sections: ManualSection[] }
interface ManualFile { doc: string; file: string; dev: number; ino: number; mtimeMs: number; size: number }

const defaultRoot = fileURLToPath(new URL('../../../../docs/', import.meta.url));
const categories = ['guide', 'modes', 'extend', 'architecture'];
const cache = new Map<Language, { signature: string; pages: ManualPage[] }>();

function parsePage(doc: string, markdown: string, lang: Language): ManualPage {
  const overview = lang === 'en' ? 'Overview' : '概述';
  const source = `docs/${lang === 'en' ? 'en/' : ''}${doc}`;
  const page: ManualPage = { doc, title: doc, sections: [] };
  let title = overview;
  let anchor = '';
  let lines: string[] = [];
  let fence = '';
  const finishSection = () => {
    page.sections.push({ title, body: lines.join('\n').trim(), source: anchor ? `${source}#${anchor}` : source });
    lines = [];
  };

  for (const line of markdown.replace(/^\uFEFF/, '').split(/\r?\n/)) {
    const marker = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (fence) {
      if (marker && marker[1].startsWith(fence) && !marker[2].trim()) fence = '';
    } else if (marker && !(marker[1][0] === '`' && marker[2].includes('`'))) {
      fence = marker[1];
    } else {
      const heading = /^ {0,3}(#{1,3})[ \t]+(.+?)\s*$/.exec(line);
      if (heading) {
        const label = heading[2].replace(/[ \t]+#+$/, '').trim();
        if (heading[1] === '#' && !anchor && page.sections.length === 0) {
          page.title = label;
        } else {
          finishSection();
          title = label;
        }
        anchor = label;
        continue;
      }
    }
    lines.push(line);
  }
  finishSection();
  return page;
}

function publicFileName(name: string): boolean {
  return /^[\p{L}\p{N}_-][\p{L}\p{N}_. -]*\.md$/u.test(name) && !name.includes('..');
}

function loadPages(docsRoot: string, lang: Language): ManualPage[] {
  // Only enumerate immediate files. Reject links at the root, locale, category and file levels.
  const directoryPath = path.resolve(docsRoot);
  if (!lstatSync(directoryPath).isDirectory()) throw new Error('PUBLIC_MANUAL_UNAVAILABLE');
  const root = realpathSync.native(directoryPath);
  const base = lang === 'en' ? path.join(root, 'en') : root;
  if (!lstatSync(base, { throwIfNoEntry: false })?.isDirectory()) return [];
  const files: ManualFile[] = [];
  for (const category of categories) {
    const directory = path.join(base, category);
    if (!lstatSync(directory, { throwIfNoEntry: false })?.isDirectory()) continue;
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      if (!entry.isFile() || !publicFileName(entry.name)) continue;
      const file = path.join(directory, entry.name);
      const stat = lstatSync(file);
      if (!stat.isFile() || path.relative(file, realpathSync.native(file)) !== '') continue;
      files.push({ doc: `${category}/${entry.name}`, file, dev: stat.dev, ino: stat.ino, mtimeMs: stat.mtimeMs, size: stat.size });
    }
  }

  files.sort((a, b) => a.doc.localeCompare(b.doc, 'en'));
  const signature = JSON.stringify(files);
  const prior = cache.get(lang);
  if (prior?.signature === signature) return prior.pages;
  const pages = files.map(({ doc, file, dev, ino }) => {
    const fd = openSync(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    try {
      const opened = fstatSync(fd);
      if (!opened.isFile() || opened.dev !== dev || opened.ino !== ino) throw new Error('PUBLIC_MANUAL_CHANGED');
      return parsePage(doc, readFileSync(fd, 'utf8'), lang);
    } finally {
      closeSync(fd);
    }
  });
  cache.set(lang, { signature, pages });
  return pages;
}

function withPages(options: ManualOptions, lang: Language, render: (pages: ManualPage[]) => ManualResult): ManualResult {
  let pages: ManualPage[];
  try {
    pages = loadPages(options.docsRoot ?? defaultRoot, lang);
  } catch {
    pages = [];
  }
  if (!pages.length) return { ok: false, result: lang === 'en' ? 'Public manual unavailable.' : '公开使用手册暂不可读。' };
  return render(pages);
}

function normalize(text: string): string {
  return text.trim().replace(/\s+/gu, ' ').toLowerCase();
}

function termsOf(query: string): string[] {
  const terms = new Set<string>();
  for (const word of query.match(/[a-z0-9_]+|[\u4e00-\u9fff]+/g) ?? []) {
    if (word.length === 1 || /^[a-z0-9_]/.test(word)) terms.add(word);
    else for (let i = 1; i < word.length; i++) terms.add(word.slice(i - 1, i + 1));
  }
  return [...terms];
}

function bounded(value: number | undefined, fallback: number, max: number): number {
  return value !== undefined && Number.isFinite(value) ? Math.min(max, Math.max(1, Math.floor(value))) : fallback;
}

interface Term { token: string; weight: number }
function relevance(text: string, phrase: string, terms: Term[]): number {
  let score = 0;
  for (const { token, weight } of terms) if (text.includes(token)) score += weight;
  if (score && text.includes(phrase)) score += 6;
  return score;
}

function excerpt(body: string, phrase: string, terms: Term[]): string {
  const text = body.replace(/\s+/gu, ' ').trim();
  const width = 250;
  if (text.length <= width) return text;
  let best = -1;
  let start = 0;
  // Find a cluster of matching words and leave room for the explanation that follows it.
  for (let i = 0; i < text.length; i += 60) {
    const score = relevance(text.slice(i, i + 120).toLowerCase(), phrase, terms);
    if (score > best) { best = score; start = Math.min(i, text.length - width); }
  }
  return (start ? '…' : '') + text.slice(start, start + width) + (start + width < text.length ? '…' : '');
}

export function searchPublicManual(options: ManualOptions & { query: string; limit?: number }): ManualResult {
  const phrase = normalize(options.query);
  const lang = options.lang ?? (/[\u4e00-\u9fff]/.test(phrase) ? 'zh' : 'en');
  return withPages(options, lang, pages => {
    const sections = pages.flatMap(page => page.sections.map(section => ({
      page, section, heading: normalize(page.title + '\n' + section.title), body: normalize(section.body),
    })));
    const terms = termsOf(phrase).map(token => {
      const frequency = sections.filter(row => row.heading.includes(token) || row.body.includes(token)).length;
      return { token, weight: 1 + Math.log((1 + sections.length) / (1 + frequency)) };
    });
    const matches = sections.map(row => {
      // A repeated workspace name in the prose should not outweigh a distinct matching term.
      const bodyTerms = terms.filter(term => !row.heading.includes(term.token));
      const score = 4 * relevance(row.heading, phrase, terms) + relevance(row.body, phrase, bodyTerms);
      return { ...row, score };
    }).filter(row => row.score > 0).sort((a, b) => b.score - a.score).slice(0, bounded(options.limit, 4, 6));
    if (!matches.length) {
      const title = lang === 'en' ? 'No matching sections. Public documents:' : '未找到匹配小节。可查阅以下公开文档：';
      return { ok: true, result: [title, ...pages.map(page => `${page.doc} — ${page.title}`)].join('\n') };
    }
    const hits = matches.map(({ page, section }) => [
      `doc: ${page.doc} | section: ${section.title}`, `source: ${section.source}`,
      excerpt(section.body, phrase, terms),
    ].join('\n'));
    const next = lang === 'en' ? 'Read a section with view="manual", doc, section and lang="en".'
      : '用 view="manual"、doc 和 section 精读命中小节。';
    return { ok: true, result: [...hits, next].join('\n\n') };
  });
}

export function readPublicManualSection(options: ManualOptions & { doc: string; section?: string; maxChars?: number }): ManualResult {
  const relative = options.doc.trim().replace(/^docs\//, '');
  const englishPath = relative.startsWith('en/');
  const lang = englishPath ? 'en' : options.lang ?? 'zh';
  const doc = englishPath ? relative.slice(3) : relative;
  const parts = doc.split('/');
  const missing = { ok: false, result: lang === 'en' ? 'Public document not found.' : '未找到该公开文档。' };
  if (parts.length !== 2 || !categories.includes(parts[0]) || !publicFileName(parts[1])) return missing;
  return withPages(options, lang, pages => {
    const page = pages.find(item => item.doc === doc);
    if (!page) return missing;
    const wanted = normalize(options.section ?? '').replace(/^#{1,6}\s*/, '');
    const selected = wanted ? page.sections.find(item => normalize(item.title) === wanted) : page.sections[0];
    const contents = [lang === 'en' ? 'Sections:' : '小节目录：', ...page.sections.map(item => `- ${item.title}`)].join('\n');
    if (!selected) {
      const message = lang === 'en' ? 'Section not found.' : '未找到指定小节。';
      return { ok: false, result: `${message}\n${contents}` };
    }
    const cap = bounded(options.maxChars, 4000, 8000);
    let body = selected.body;
    if (body.length > cap) {
      const cut = body.lastIndexOf('\n', cap);
      body = body.slice(0, cut >= cap * 0.85 ? cut : cap).trimEnd();
      body += lang === 'en' ? '\n[… truncated]' : '\n[… 正文已截断]';
    }
    const result = [`${page.title} · ${selected.title}`, `source: ${selected.source}`, body];
    if (!wanted) result.push(contents);
    return { ok: true, result: result.filter(Boolean).join('\n\n') };
  });
}
