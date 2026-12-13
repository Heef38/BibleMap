/**
 * The Father, a book in progress, on an unlisted page at /thefather. Nothing on the site links there,
 * the pages carry noindex and vercel.json adds an X-Robots-Tag, so the link is shared by hand.
 *
 * The chapters are written in Word. data/the-father/book.json lists them in reading order (a "gap"
 * entry stands for chapters not written yet), and each chapter's text is kept in data/the-father/<slug>.md.
 *
 *   pnpm tsx scripts/the-father.ts import <folder>    Word → data/the-father/<slug>.md for each chapter whose .docx is in <folder>
 *   pnpm tsx scripts/the-father.ts build [--no-pdf]   .md → public/thefather: the contents page, a page per chapter, and PDFs sized for a phone
 *
 * The PDFs are printed by Chrome over the DevTools protocol: Windows Chrome under WSL, or whatever CHROME names.
 *
 * The .md format, one blank line between blocks: "> **Matthew 1:18-25** text" is a passage of Scripture (passages
 * in a row share one box), "## " a section heading, a paragraph of only "…" or "* * *" a pause, *italic*, **bold**,
 * a line ending in \ a line break, and \* a literal asterisk. Import reads Word's Quote styles as Scripture, and
 * Word's headings, or a short line with no indent and no tab, as section headings.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync, spawn } from 'node:child_process'
import { pathToFileURL } from 'node:url'
import { strFromU8, unzipSync } from 'fflate'
import { SITE } from '../src/config/site'

const ROOT = path.resolve(import.meta.dirname, '..')
const DATA = path.join(ROOT, 'data', 'the-father')
const OUT = path.join(ROOT, 'public', 'thefather')
const BASE = '/thefather'

type Chapter = { slug: string; title: string; label: string; source: string }
type Entry = Chapter | { gap: string }
type Book = {
  title: string
  kicker: string
  /** Shown on the contents page, at the top of every chapter, in every PDF and in link previews. */
  warning?: string
  /** Files in public/thefather: a wide banner for the contents page and the PDF cover, a square for link previews, and an icon. */
  logo?: { banner: { file: string; width: number; height: number }; square: string; icon: string }
  chapters: Entry[]
}

const isChapter = (e: Entry): e is Chapter => 'slug' in e
const book = JSON.parse(fs.readFileSync(path.join(DATA, 'book.json'), 'utf8')) as Book
const chapters = book.chapters.filter(isChapter)
const mdFile = (c: Chapter) => path.join(DATA, `${c.slug}.md`)
const pdfName = (c?: Chapter) => (c ? `the-father-${c.slug}.pdf` : 'the-father.pdf')
const pdfDownloadName = (c?: Chapter) => (c ? `${book.title} - ${c.title}.pdf` : `${book.title}.pdf`)

// ---------------------------------------------------------------------------------------------
// Word → .md

type Run = { text: string; i: boolean; b: boolean }
type Para = { style: string; indented: boolean; runs: Run[] }

const ENTITIES: Record<string, string> = { lt: '<', gt: '>', quot: '"', apos: "'", amp: '&' }
const unxml = (s: string) =>
  s.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (m, e: string) =>
    e[0] === '#' ? String.fromCodePoint(/^#x/i.test(e) ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)) : (ENTITIES[e] ?? m),
  )

function toggled(rPr: string, tag: 'i' | 'b') {
  const m = new RegExp(`<w:${tag}(?:\\s+w:val="([^"]*)")?\\s*/>`).exec(rPr)
  return !!m && !['0', 'false', 'off'].includes(m[1] ?? '')
}

function readDocx(file: string): Para[] {
  const files = unzipSync(new Uint8Array(fs.readFileSync(file)), { filter: (f) => f.name === 'word/document.xml' })
  const xml = strFromU8(files['word/document.xml'])
  const paras: Para[] = []
  for (const [p] of xml.matchAll(/<w:p(?=[\s>/])[^>]*?(?:\/>|>[\s\S]*?<\/w:p>)/g)) {
    const pPr = /<w:pPr>([\s\S]*?)<\/w:pPr>/.exec(p)?.[1] ?? ''
    const style = /<w:pStyle w:val="([^"]*)"/.exec(pPr)?.[1] ?? ''
    const indented = /<w:ind\b[^>]*\bw:(?:firstLine|left|start)="[1-9]/.test(pPr)
    const runs: Run[] = []
    for (const [, inner] of p.matchAll(/<w:r(?=[\s>])[^>]*>([\s\S]*?)<\/w:r>/g)) {
      const rPr = /<w:rPr>([\s\S]*?)<\/w:rPr>/.exec(inner)?.[1] ?? ''
      const rStyle = /<w:rStyle w:val="([^"]*)"/.exec(rPr)?.[1] ?? ''
      const i = toggled(rPr, 'i') || /Emphasis/i.test(rStyle)
      const b = toggled(rPr, 'b') || /Strong/i.test(rStyle)
      let text = ''
      for (const t of inner.replace(/<w:rPr>[\s\S]*?<\/w:rPr>/, '').matchAll(/<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>|<w:(tab|br|cr|noBreakHyphen)\b[^>]*\/>/g)) {
        if (t[1] !== undefined) text += unxml(t[1])
        else text += t[2] === 'tab' ? '\t' : t[2] === 'noBreakHyphen' ? '-' : '\n'
      }
      if (!text) continue
      const last = runs.at(-1)
      if (last && last.i === i && last.b === b) last.text += text
      else runs.push({ text, i, b })
    }
    paras.push({ style, indented, runs })
  }
  return paras
}

const escapeMd = (s: string) => s.replace(/\\/g, '\\\\').replace(/\*/g, '\\*')

/** Runs → inline .md, with line breaks left as \n. Markers hug the words, so spaces stay outside them. */
function runsToMd(runs: Run[]) {
  return runs
    .map((r) => {
      const text = escapeMd(r.text.replace(/\t/g, ' '))
      const mark = (r.b ? '**' : '') + (r.i ? '*' : '')
      if (!mark) return text
      const [, lead, core, trail] = /^(\s*)([\s\S]*?)(\s*)$/.exec(text)!
      return core ? `${lead}${mark}${core}${mark}${trail}` : text
    })
    .join('')
    .replace(/[ \t]+\n/g, '\n')
    .trim()
}

const isPause = (s: string) => /^[\s.…*·•~#–—-]+$/.test(s)
const REF = /^((?:[1-3] ?)?[A-Z][A-Za-z ]*? \d+:\d+[\d:,\s–-]*?)\s*[–—-]\s+([\s\S]+)$/
const hardBreaks = (s: string) => s.replace(/\n/g, '\\\n')

function toMarkdown(paras: Para[]) {
  const blocks: string[] = []
  for (const p of paras) {
    const plain = p.runs.map((r) => r.text).join('')
    if (!plain.trim()) continue
    const md = runsToMd(p.runs)
    if (/quote/i.test(p.style)) {
      for (const passage of md.split(/\n\s*\n/)) {
        const m = REF.exec(passage.trim())
        const body = m ? `**${m[1].trim()}** ${m[2].trim()}` : passage.trim()
        blocks.push(hardBreaks(body).replace(/^/gm, '> '))
      }
      continue
    }
    const unindented = !p.indented && !/^\s*\t/.test(plain)
    const looksLikeHeading = unindented && plain.trim().length <= 80 && !/^[“"‘']/.test(plain.trim()) && !isPause(plain)
    if (/^(heading|title|subtitle)/i.test(p.style) || looksLikeHeading) blocks.push(`## ${md.replace(/\n/g, ' ')}`)
    else blocks.push(hardBreaks(md))
  }
  return blocks.join('\n\n') + '\n'
}

function importChapters(folder: string) {
  let found = 0
  for (const c of chapters) {
    const docx = path.join(folder, c.source)
    if (!fs.existsSync(docx)) {
      console.log(`  - ${c.title}: no ${c.source} in ${folder}, left as it was`)
      continue
    }
    const md = toMarkdown(readDocx(docx))
    fs.writeFileSync(mdFile(c), md)
    console.log(`  ✓ ${c.title}: ${c.source} → data/the-father/${c.slug}.md (${countWords(parseMd(md))} words)`)
    found++
  }
  if (!found) throw new Error(`None of the chapters' Word files are in ${folder}`)
}

// ---------------------------------------------------------------------------------------------
// .md → blocks

type Block =
  | { kind: 'passage'; ref: string; html: string }
  | { kind: 'heading'; when: string; html: string; text: string }
  | { kind: 'pause'; text: string }
  | { kind: 'p'; html: string; text: string }

const escapeHtml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

function inline(md: string) {
  return escapeHtml(md.replace(/\\\\/g, '\u0002').replace(/\\\*/g, '\u0001'))
    .replace(/\\\n/g, '<br>')
    .replace(/\s*\n\s*/g, ' ')
    .replace(/\*\*\*(.+?)\*\*\*/g, '<strong><em>$1</em></strong>')
    .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
    .replace(/\*(.+?)\*/g, '<em>$1</em>')
    .replace(/\u0001/g, '*')
    .replace(/\u0002/g, '\\')
}

const plainText = (md: string) => md.replace(/\\([\\*])/g, '$1').replace(/\*+/g, '')

function parseMd(md: string): Block[] {
  return md
    .replace(/\r/g, '')
    .split(/\n\s*\n/)
    .map((b) => b.trim())
    .filter(Boolean)
    .map((b): Block => {
      if (b.startsWith('>')) {
        const body = b.replace(/^>[ \t]?/gm, '')
        const m = /^\*\*(.+?)\*\*\s*([\s\S]*)$/.exec(body)
        return { kind: 'passage', ref: m ? m[1] : '', html: inline(m ? m[2] : body) }
      }
      if (b.startsWith('## ')) {
        const text = b.slice(3).trim()
        // "9 AM – The soldiers crucify Jesus": a short lead before a dash reads as a time or place above the heading.
        const m = /^(.{1,12}?)\s+[–—-]\s+(.+)$/.exec(text)
        return { kind: 'heading', when: m ? inline(m[1]) : '', html: inline(m ? m[2] : text), text: plainText(text) }
      }
      if (isPause(b)) return { kind: 'pause', text: b }
      return { kind: 'p', html: inline(b), text: plainText(b) }
    })
}

const countWords = (blocks: Block[]) =>
  blocks.reduce((n, b) => n + (b.kind === 'p' || b.kind === 'heading' ? (b.text.match(/\S+/g)?.length ?? 0) : 0), 0)

/** "Matthew 27 · Mark 15 · Luke 23 · John 19" from the passages at the head of a chapter. */
function scriptureSummary(blocks: Block[]) {
  const seen: string[] = []
  for (const b of blocks) {
    if (b.kind !== 'passage') continue
    const m = /^(.+?) (\d+):/.exec(b.ref)
    const key = m ? `${m[1]}\u00a0${m[2]}` : b.ref
    if (key && !seen.includes(key)) seen.push(key)
  }
  return seen.join(' · ')
}

function renderBlocks(blocks: Block[]) {
  const out: string[] = []
  let inScripture = false
  for (const b of blocks) {
    if (b.kind === 'passage' && !inScripture) out.push('<aside class="scripture" aria-label="Scripture">')
    if (b.kind !== 'passage' && inScripture) out.push('</aside>')
    inScripture = b.kind === 'passage'
    if (b.kind === 'passage')
      out.push(`<div class="passage">${b.ref ? `<p class="ref">${escapeHtml(b.ref)}</p>` : ''}<p>${b.html}</p></div>`)
    else if (b.kind === 'heading') out.push(`<h2>${b.when ? `<span class="when">${b.when}</span>` : ''}${b.html}</h2>`)
    else if (b.kind === 'pause') out.push(`<p class="pause" aria-hidden="true">${escapeHtml(b.text)}</p>`)
    else out.push(`<p>${b.html}</p>`)
  }
  if (inScripture) out.push('</aside>')
  return out.join('\n')
}

// ---------------------------------------------------------------------------------------------
// Pages

const SIZES = ['18px', '20px', '22px', '24px', '27px', '30px', '34px']
const DEFAULT_SIZE = 2
const FONTS =
  'https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600&family=Source+Serif+4:ital,opsz,wght@0,8..60,400;0,8..60,600;1,8..60,400&display=swap'

const DARK = `color-scheme: dark; --page: #121210; --surface: #1c1b19; --surface-2: #242320; --ink: #f0eee8; --ink-2: #c8c6bc;
  --muted: #a3a197; --line: #2d2c29; --line-strong: #46443f; --accent: #6ea6ef; --accent-ink: #0e1a2b;
  --warn: #f4a46e; --warn-bg: #2b1e16; --warn-line: #6e4126;`

const CSS = `
:root { color-scheme: light; --page: #f5f3ee; --surface: #fcfbf8; --surface-2: #ede9e0; --ink: #1c1b18; --ink-2: #4d4a43;
  --muted: #6b675f; --line: #e3dfd5; --line-strong: #c9c3b5; --accent: #1c5cab; --accent-ink: #ffffff;
  --warn: #9a3412; --warn-bg: #fbece1; --warn-line: #e8b08a; --size: ${SIZES[DEFAULT_SIZE]};
  --serif: "Source Serif 4", "Iowan Old Style", "Palatino Linotype", Georgia, serif;
  --sans: Inter, ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; }
:root[data-theme="dark"] { ${DARK} }
@media (prefers-color-scheme: dark) { :root:not([data-theme="light"]) { ${DARK} } }
* { box-sizing: border-box; }
html { -webkit-text-size-adjust: 100%; text-size-adjust: 100%; }
body { margin: 0; background: var(--page); color: var(--ink); font-family: var(--serif); line-height: 1.65; overflow-wrap: break-word; }
a { color: var(--accent); }
:focus-visible { outline: 3px solid var(--accent); outline-offset: 2px; }
.bar { max-width: 760px; margin: 0 auto; padding: 8px 12px; font: 600 18px/1.2 var(--sans); }
.controls { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.bar .back { margin-bottom: 4px; display: inline-flex; align-items: center; gap: 6px; min-height: 48px; padding: 0 8px; border-radius: 12px; text-decoration: none; }
.bar .back svg { width: 22px; height: 22px; }
.size { display: flex; align-items: center; gap: 8px; font-size: 16px; font-weight: 500; color: var(--ink-2); }
.size button { min-width: 54px; min-height: 48px; padding: 0 10px; border: 1px solid var(--line-strong); border-radius: 12px;
  background: var(--surface); color: var(--ink); font: 600 17px/1 var(--sans); cursor: pointer; }
.size button.up { font-size: 23px; }
.size button:disabled { opacity: 0.35; cursor: default; }
.theme { min-height: 48px; padding: 0 14px; border: 1px solid var(--line-strong); border-radius: 12px; background: var(--surface); color: var(--ink);
  font: 600 17px/1 var(--sans); cursor: pointer; }
.theme span { align-items: center; gap: 8px; }
.theme svg { width: 22px; height: 22px; }
/* The button names the mode it switches to, so it reads right before any script runs. */
.theme .to-dark { display: inline-flex; }
.theme .to-light { display: none; }
:root[data-theme="dark"] .theme .to-dark { display: none; }
:root[data-theme="dark"] .theme .to-light { display: inline-flex; }
@media (prefers-color-scheme: dark) {
  :root:not([data-theme="light"]) .theme .to-dark { display: none; }
  :root:not([data-theme="light"]) .theme .to-light { display: inline-flex; }
}
main { max-width: 760px; margin: 0 auto; padding: 16px 20px 8px; font-size: var(--size); }
.kicker { margin: 0 0 0.35em; font: 600 0.72em/1.3 var(--sans); letter-spacing: 0.08em; text-transform: uppercase; color: var(--accent); }
h1 { margin: 0 0 0.9em; font-size: 2.1em; line-height: 1.1; font-weight: 600; letter-spacing: -0.01em; }
p { margin: 0 0 1em; }
.scripture { margin: 0 0 2em; padding: 1em 1.1em; background: var(--surface-2); border-left: 4px solid var(--accent); border-radius: 4px 14px 14px 4px; }
.passage + .passage { margin-top: 1.1em; padding-top: 1.1em; border-top: 1px solid var(--line-strong); }
.passage p { margin: 0; }
.passage .ref { margin: 0 0 0.3em; font: 600 0.8em/1.3 var(--sans); color: var(--ink-2); }
h2 { margin: 2.2em 0 0.8em; font-size: 1.3em; line-height: 1.25; font-weight: 600; }
h2 .when { display: block; margin-bottom: 0.35em; font: 600 0.58em/1.3 var(--sans); letter-spacing: 0.08em; text-transform: uppercase; color: var(--accent); }
.pause { text-align: center; letter-spacing: 0.4em; color: var(--ink-2); }
.after { max-width: 760px; margin: 0 auto; padding: 28px 20px 8px; display: grid; gap: 14px; font-family: var(--sans); }
.after .note { margin: 0; font: italic 19px/1.5 var(--serif); color: var(--ink-2); text-align: center; }
.btn { display: flex; align-items: center; gap: 14px; min-height: 64px; padding: 12px 18px; border: 1px solid var(--line-strong); border-radius: 14px;
  background: var(--surface); color: var(--ink); text-decoration: none; font: 600 19px/1.3 var(--sans); }
.btn > span { flex: 1; }
.btn small { display: block; margin-bottom: 2px; font-size: 16px; font-weight: 500; color: var(--ink-2); }
.btn .title { display: block; font: 600 24px/1.2 var(--serif); }
.btn svg { flex: none; width: 26px; height: 26px; }
.btn.primary { background: var(--accent); border-color: var(--accent); color: var(--accent-ink); }
.btn.primary small { color: inherit; opacity: 0.88; }
.book h1 { margin-bottom: 0.3em; font-size: 2.6em; }
.book h1.logo { margin: 4px 0 0.6em; font-size: 1em; line-height: 0; }
.logo img { display: block; width: 100%; height: auto; border-radius: 16px; }
.warning { display: flex; gap: 0.6em; align-items: flex-start; margin: 0 0 1.8em; padding: 0.75em 0.9em; border: 2px solid var(--warn-line);
  border-radius: 14px; background: var(--warn-bg); font: 0.8em/1.45 var(--sans); }
.warning svg { flex: none; width: 1.6em; height: 1.6em; color: var(--warn); }
.warning p { margin: 0; }
.warning strong { display: block; color: var(--warn); font-weight: 700; }
.lede { margin: 0 0 1.4em; color: var(--ink-2); }
.toc { display: grid; gap: 14px; margin: 0 0 2.4em; padding: 0; list-style: none; }
.toc a { display: block; padding: 0.7em 0.85em; border: 1px solid var(--line-strong); border-radius: 14px; background: var(--surface); color: var(--ink); text-decoration: none; }
.toc .label { display: block; font: 600 0.68em/1.3 var(--sans); letter-spacing: 0.08em; text-transform: uppercase; color: var(--accent); }
.toc .title { display: block; margin: 0.1em 0 0.15em; font-size: 1.45em; line-height: 1.2; font-weight: 600; }
.toc .meta { display: block; font: 0.76em/1.45 var(--sans); color: var(--ink-2); }
.toc .gap { padding: 0.7em 0.85em; border: 2px dashed var(--line-strong); border-radius: 14px; color: var(--ink-2); font-style: italic; text-align: center; }
.section { margin: 0 0 0.4em; font: 600 0.72em/1.3 var(--sans); letter-spacing: 0.08em; text-transform: uppercase; color: var(--ink-2); }
.downloads { display: grid; gap: 12px; margin: 0.6em 0 1em; }
footer { max-width: 760px; margin: 0 auto; padding: 28px 20px 44px; text-align: center; font: 16px/1.5 var(--sans); color: var(--muted); }
footer a { color: inherit; }
`

// Before first paint: light or dark (the reader's choice here, else the site's, else the phone's), and the text size.
const HEAD_SCRIPT = `try{var t=localStorage.getItem('thefather.theme');
if(t!=='light'&&t!=='dark'){var s=JSON.parse(localStorage.getItem('biblemap.settings')||'{}');t=s&&s.state&&s.state.theme}
if(t==='light'||t==='dark')document.documentElement.dataset.theme=t;
var z=localStorage.getItem('thefather.size'),S=${JSON.stringify(SIZES)};if(z!==null&&S[+z])document.documentElement.style.setProperty('--size',S[+z])}catch(e){}`

const SIZE_SCRIPT = `(function(){var S=${JSON.stringify(SIZES)},k='thefather.size',i=${DEFAULT_SIZE};
try{var z=localStorage.getItem(k);if(z!==null&&S[+z])i=+z}catch(e){}
var bs=document.querySelectorAll('[data-step]');
function show(){bs.forEach(function(b){b.disabled=+b.dataset.step<0?i===0:i===S.length-1})}
bs.forEach(function(b){b.addEventListener('click',function(){i=Math.max(0,Math.min(S.length-1,i+(+b.dataset.step)));
document.documentElement.style.setProperty('--size',S[i]);try{localStorage.setItem(k,String(i))}catch(e){}show()})});show()})()`

const THEME_SCRIPT = `(function(){var d=document.documentElement,b=document.querySelector('[data-theme-toggle]'),mq=matchMedia('(prefers-color-scheme: dark)');
function now(){return d.dataset.theme||(mq.matches?'dark':'light')}
function show(){var t=now();b.setAttribute('aria-label',t==='dark'?'Switch to light mode':'Switch to dark mode');
document.querySelectorAll('meta[name=theme-color]').forEach(function(m){m.content=t==='dark'?'#121210':'#f5f3ee'})}
b.addEventListener('click',function(){var t=now()==='dark'?'light':'dark';d.dataset.theme=t;try{localStorage.setItem('thefather.theme',t)}catch(e){}show()});
if(mq.addEventListener)mq.addEventListener('change',show);show()})()`

const ICON = {
  moon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z"/></svg>',
  sun: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2.5v2m0 15v2M4.6 4.6 6 6m12 12 1.4 1.4M2.5 12h2m15 0h2M4.6 19.4 6 18M18 6l1.4-1.4"/></svg>',
  back: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 5l-7 7 7 7"/></svg>',
  next: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 5l7 7-7 7"/></svg>',
  warning:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3.5 2.5 20h19z"/><path d="M12 10v4.5m0 3v.01"/></svg>',
  download:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 4v11m-5-5 5 5 5-5M5 20h14"/></svg>',
}

const warningBox = () =>
  book.warning ? `<div class="warning" role="note">${ICON.warning}<p><strong>Warning</strong>${escapeHtml(book.warning)}</p></div>` : ''

const HEAD_ICONS = book.logo
  ? `<link rel="icon" type="image/png" sizes="180x180" href="${BASE}/${book.logo.icon}">
<link rel="apple-touch-icon" href="${BASE}/${book.logo.icon}">
<meta property="og:image" content="${SITE.url}${BASE}/${book.logo.square}">
<meta name="twitter:card" content="summary">`
  : `<link rel="icon" type="image/png" sizes="32x32" href="/brand/favicon-light-32.png" media="(prefers-color-scheme: light)">
<link rel="icon" type="image/png" sizes="32x32" href="/brand/favicon-dark-32.png" media="(prefers-color-scheme: dark)">
<link rel="apple-touch-icon" href="/brand/apple-touch-icon.png">`

function page(o: { title: string; description: string; back: boolean; main: string; after?: string }) {
  const description = [o.description, book.warning].filter(Boolean).join(' ')
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<meta name="color-scheme" content="light dark">
<meta name="theme-color" content="#f5f3ee" media="(prefers-color-scheme: light)">
<meta name="theme-color" content="#121210" media="(prefers-color-scheme: dark)">
<title>${escapeHtml(o.title)}</title>
<meta name="description" content="${escapeHtml(description)}">
<meta property="og:title" content="${escapeHtml(o.title)}">
<meta property="og:description" content="${escapeHtml(description)}">
<meta property="og:site_name" content="Bible-Map">
${HEAD_ICONS}
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link rel="stylesheet" href="${FONTS}">
<script>${HEAD_SCRIPT}</script>
<style>${CSS}</style>
</head>
<body>
<header class="bar">
${o.back ? `<a class="back" href="${BASE}">${ICON.back}All chapters</a>` : ''}
<div class="controls">
<div class="size" role="group" aria-label="Text size">Text size
<button type="button" data-step="-1" aria-label="Smaller text">A−</button>
<button type="button" class="up" data-step="1" aria-label="Larger text">A+</button>
</div>
<button type="button" class="theme" data-theme-toggle aria-label="Switch to dark mode"><span class="to-dark">${ICON.moon}Dark</span><span class="to-light">${ICON.sun}Light</span></button>
</div>
</header>
${o.main}
${o.after ?? ''}
<footer><a href="/">bible-map.com</a></footer>
<script>${SIZE_SCRIPT}</script>
<script>${THEME_SCRIPT}</script>
<script defer src="/_vercel/insights/script.js"></script>
</body>
</html>
`
}

function fileSize(file: string) {
  if (!fs.existsSync(file)) return ''
  const kb = fs.statSync(file).size / 1024
  return kb < 1000 ? `${Math.max(1, Math.round(kb))} KB` : `${(kb / 1024).toFixed(1)} MB`
}

function downloadButton(c: Chapter | undefined, title: string, primary = false) {
  const size = fileSize(path.join(OUT, pdfName(c)))
  return `<a class="btn${primary ? ' primary' : ''}" href="${BASE}/${pdfName(c)}" download="${escapeHtml(pdfDownloadName(c))}">${ICON.download}<span><small>PDF sized for a phone${size ? ` · ${size}` : ''}</small>${escapeHtml(title)}</span></a>`
}

type Built = { chapter: Chapter; blocks: Block[]; words: number }

const minutes = (words: number) => `about ${Math.max(1, Math.round(words / 180))} minutes`

function chapterPage(b: Built) {
  const at = book.chapters.indexOf(b.chapter)
  const rest = book.chapters.slice(at + 1)
  const next = rest.find(isChapter)
  const skipsGap = next ? rest.slice(0, rest.indexOf(next)).some((e) => !isChapter(e)) : false
  const after = [
    next && skipsGap ? `<p class="note">The chapters in between are still being written.</p>` : '',
    next
      ? `<a class="btn primary" href="${BASE}/${next.slug}"><span><small>${skipsGap ? `Skip ahead to ${next.label.toLowerCase()}` : `Next: ${escapeHtml(next.label)}`}</small><span class="title">${escapeHtml(next.title)}</span></span>${ICON.next}</a>`
      : '',
    `<a class="btn${next ? '' : ' primary'}" href="${BASE}">${ICON.back}<span>All chapters</span></a>`,
    downloadButton(b.chapter, 'Download this chapter'),
  ].filter(Boolean)
  return page({
    title: `${b.chapter.title} · ${book.title}`,
    description: `${b.chapter.label} of ${book.title}.`,
    back: true,
    main: `<main>
<p class="kicker">${escapeHtml(b.chapter.label)}</p>
<h1>${escapeHtml(b.chapter.title)}</h1>
${warningBox()}
${renderBlocks(b.blocks)}
</main>`,
    after: `<nav class="after" aria-label="Keep reading">\n${after.join('\n')}\n</nav>`,
  })
}

function indexPage(built: Built[]) {
  const toc = book.chapters.map((e) => {
    if (!isChapter(e)) return `<li class="gap">${escapeHtml(e.gap)}</li>`
    const b = built.find((x) => x.chapter === e)!
    const meta = [scriptureSummary(b.blocks), minutes(b.words)].filter(Boolean).join(' · ')
    return `<li><a href="${BASE}/${e.slug}"><span class="label">${escapeHtml(e.label)}</span><span class="title">${escapeHtml(e.title)}</span><span class="meta">${escapeHtml(meta)}</span></a></li>`
  })
  return page({
    title: book.title,
    description: `${book.kicker}.`,
    back: false,
    main: `<main class="book">
${
      book.logo
        ? `<h1 class="logo"><img src="${BASE}/${book.logo.banner.file}" alt="${escapeHtml(book.title)}" width="${book.logo.banner.width}" height="${book.logo.banner.height}"></h1>
<p class="kicker">${escapeHtml(book.kicker)}</p>`
        : `<p class="kicker">${escapeHtml(book.kicker)}</p>
<h1>${escapeHtml(book.title)}</h1>`
    }
${warningBox()}
<p class="lede">Tap a chapter to start reading.</p>
<ol class="toc">
${toc.join('\n')}
</ol>
<h2 class="section">Read it as a PDF</h2>
<div class="downloads">
${downloadButton(undefined, chapters.length > 1 ? 'The whole book so far' : 'The whole book')}
${chapters.map((c) => downloadButton(c, c.title)).join('\n')}
</div>
</main>`,
  })
}

// ---------------------------------------------------------------------------------------------
// PDFs: a phone-shaped page (4 × 7.1 in, about the shape of a phone screen) with type that reads like the web page.
// They use Palatino and Segoe UI, which Windows has and Chrome embeds, so nothing has to load from the web.

const PRINT_CSS = `
@page { size: 4in 7.1in; margin: 0.42in 0.32in 0.55in; }
html { font-size: 15pt; }
body { margin: 0; background: #fff; color: #1c1b18; font-family: "Palatino Linotype", Palatino, Georgia, serif; line-height: 1.5; }
.kicker { margin: 0 0 0.3em; font: 600 0.7em/1.3 "Segoe UI", Roboto, sans-serif; letter-spacing: 0.08em; text-transform: uppercase; color: #1c5cab; }
h1 { margin: 0 0 0.8em; font-size: 1.9em; line-height: 1.1; font-weight: 600; }
p { margin: 0 0 0.75em; orphans: 2; widows: 2; }
.scripture { margin: 0 0 1.4em; padding: 0.65em 0.75em; background: #f1eee7; border-left: 3pt solid #1c5cab; font-size: 0.93em;
  -webkit-box-decoration-break: clone; box-decoration-break: clone; }
.passage + .passage { margin-top: 0.8em; padding-top: 0.8em; border-top: 0.75pt solid #cdc8bb; }
.passage p { margin: 0; }
.passage .ref { margin: 0 0 0.2em; break-after: avoid; font: 600 0.78em/1.3 "Segoe UI", Roboto, sans-serif; color: #4d4a43; }
h2 { margin: 1.6em 0 0.6em; font-size: 1.2em; line-height: 1.25; font-weight: 600; break-after: avoid; }
h2 .when { display: block; margin-bottom: 0.3em; font: 600 0.6em/1.3 "Segoe UI", Roboto, sans-serif; letter-spacing: 0.08em; text-transform: uppercase; color: #1c5cab; }
.pause { text-align: center; letter-spacing: 0.4em; color: #4d4a43; }
.chapter + .chapter, .cover + .chapter { break-before: page; }
.cover { padding-top: 1.2in; }
.cover.with-logo { padding-top: 0.1in; }
.cover .logo { display: block; width: 100%; height: auto; margin: 0 0 0.6em; border-radius: 6pt; }
.warning { display: flex; gap: 0.5em; align-items: flex-start; margin: 0 0 1.3em; padding: 0.55em 0.7em; border: 1.5pt solid #e8b08a; border-radius: 8pt;
  background: #fbece1; font: 0.74em/1.4 "Segoe UI", Roboto, sans-serif; break-inside: avoid; }
.warning svg { flex: none; width: 1.5em; height: 1.5em; color: #9a3412; }
.warning p { margin: 0; }
.warning strong { display: block; color: #9a3412; }
.cover h1 { margin-bottom: 0.25em; font-size: 2.4em; }
.contents { margin: 2.2em 0 0; padding: 0; list-style: none; }
.contents li { margin: 0 0 0.8em; }
.contents .label { display: block; font: 600 0.68em/1.3 "Segoe UI", Roboto, sans-serif; letter-spacing: 0.08em; text-transform: uppercase; color: #1c5cab; }
.contents .gap, section.gap p { font-style: italic; color: #4d4a43; }
section.gap { padding-top: 2.2in; text-align: center; }
.closing { margin-top: 2em; text-align: center; font: 0.68em/1.5 "Segoe UI", Roboto, sans-serif; color: #6b675f; }
`

function printDoc(title: string, body: string) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${escapeHtml(title)}</title>
<style>${PRINT_CSS}</style></head><body>${body}</body></html>`
}

const printChapter = (b: Built, inBook: boolean) => `<section class="chapter">
<p class="kicker">${inBook ? '' : `${escapeHtml(book.title)} · `}${escapeHtml(b.chapter.label)}</p>
<h1>${escapeHtml(b.chapter.title)}</h1>
${inBook ? '' : warningBox()}
${renderBlocks(b.blocks)}
</section>`

const CLOSING = `<p class="closing">Read more of ${escapeHtml(book.title)} at bible-map.com${BASE}</p>`

/** The opening of the book PDF's first page: the logo (carried inside the PDF) or the title, then the warning. */
function cover() {
  const kicker = `<p class="kicker">${escapeHtml(book.kicker)}</p>`
  if (!book.logo) return `<section class="cover">${kicker}<h1>${escapeHtml(book.title)}</h1>${warningBox()}`
  const file = book.logo.banner.file
  const src = `data:image/${/\.png$/i.test(file) ? 'png' : 'jpeg'};base64,${fs.readFileSync(path.join(OUT, file)).toString('base64')}`
  return `<section class="cover with-logo"><img class="logo" src="${src}" alt="${escapeHtml(book.title)}">${kicker}${warningBox()}`
}

function printJobs(built: Built[]) {
  const jobs = built.map((b) => ({
    file: path.join(OUT, pdfName(b.chapter)),
    html: printDoc(`${b.chapter.title} · ${book.title}`, printChapter(b, false) + CLOSING),
  }))
  const contents = book.chapters
    .map((e) =>
      isChapter(e) ? `<li><span class="label">${escapeHtml(e.label)}</span>${escapeHtml(e.title)}</li>` : `<li class="gap">${escapeHtml(e.gap)}</li>`,
    )
    .join('')
  const sections = book.chapters.map((e) =>
    isChapter(e) ? printChapter(built.find((b) => b.chapter === e)!, true) : `<section class="chapter gap"><p>${escapeHtml(e.gap)}</p></section>`,
  )
  jobs.push({
    file: path.join(OUT, pdfName()),
    html: printDoc(
      book.title,
      `${cover()}<ol class="contents">${contents}</ol></section>${sections.join('')}${CLOSING}`,
    ),
  })
  return jobs
}

type Cdp = {
  send: (method: string, params?: object, sessionId?: string) => Promise<any>
  /** The next event of this name. */
  once: (method: string) => Promise<unknown>
  close: () => void
}

async function connect(url: string): Promise<Cdp> {
  const ws = new WebSocket(url)
  await new Promise((resolve, reject) => {
    ws.onopen = resolve
    ws.onerror = reject
  })
  let id = 0
  const pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>()
  const waiting: { method: string; resolve: (v: unknown) => void }[] = []
  ws.onmessage = (ev) => {
    const msg = JSON.parse(String(ev.data)) as { id?: number; method?: string; params?: unknown; result?: unknown; error?: { message: string } }
    if (msg.method) {
      const at = waiting.findIndex((w) => w.method === msg.method)
      if (at >= 0) waiting.splice(at, 1)[0].resolve(msg.params)
    }
    const p = msg.id === undefined ? undefined : pending.get(msg.id)
    if (!p) return
    pending.delete(msg.id!)
    if (msg.error) p.reject(new Error(msg.error.message))
    else p.resolve(msg.result)
  }
  return {
    send: (method, params = {}, sessionId) =>
      new Promise((resolve, reject) => {
        const n = ++id
        const timer = setTimeout(() => pending.has(n) && (pending.delete(n), reject(new Error(`Chrome did not answer ${method} in 90 s`))), 90000)
        pending.set(n, { resolve: (v) => (clearTimeout(timer), resolve(v)), reject: (e) => (clearTimeout(timer), reject(e)) })
        ws.send(JSON.stringify({ id: n, method, params, sessionId }))
      }),
    once: (method) => new Promise((resolve) => waiting.push({ method, resolve })),
    close: () => ws.close(),
  }
}

async function retry<T>(fn: () => Promise<T>, ms = 20000): Promise<T> {
  const end = Date.now() + ms
  for (;;) {
    try {
      return await fn()
    } catch (e) {
      if (Date.now() > end) throw e
    }
    await new Promise((r) => setTimeout(r, 250))
  }
}

const FOOTER = `<div style="width:100%;text-align:center;font:9px sans-serif;color:#8b877e"><span class="pageNumber"></span></div>`

async function printPdfs(jobs: { file: string; html: string }[]) {
  const windowsChrome = '/mnt/c/Program Files/Google/Chrome/Application/chrome.exe'
  const chrome = process.env.CHROME ?? (fs.existsSync(windowsChrome) ? windowsChrome : 'google-chrome')
  // Windows Chrome needs Windows paths for its profile and for the pages it prints.
  const winTemp = chrome.endsWith('.exe') ? execFileSync('cmd.exe', ['/c', 'echo %TEMP%'], { cwd: '/mnt/c', encoding: 'utf8' }).trim() : ''
  const toWsl = (p: string) => execFileSync('wslpath', ['-u', p], { encoding: 'utf8' }).trim()
  const profile = winTemp ? `${winTemp}\\the-father-print` : fs.mkdtempSync(path.join(os.tmpdir(), 'the-father-print-'))
  const pages = winTemp ? toWsl(`${winTemp}\\the-father-pages`) : fs.mkdtempSync(path.join(os.tmpdir(), 'the-father-pages-'))
  const pageUrl = (file: string) => (winTemp ? `file:///${execFileSync('wslpath', ['-m', file], { encoding: 'utf8' }).trim()}` : pathToFileURL(file).href)
  fs.mkdirSync(pages, { recursive: true })
  const port = 9300 + Math.floor(Math.random() * 600)
  const args = ['--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check', 'about:blank']
  const proc = spawn(chrome, args, { stdio: 'ignore' })
  try {
    const version = await retry(async () => (await fetch(`http://127.0.0.1:${port}/json/version`)).json() as Promise<{ webSocketDebuggerUrl: string }>)
    const cdp = await connect(version.webSocketDebuggerUrl)
    try {
      const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank' })
      const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true })
      const tab = (method: string, params?: object) => cdp.send(method, params, sessionId)
      await tab('Page.enable')
      for (const [n, job] of jobs.entries()) {
        const html = path.join(pages, `${n}.html`)
        fs.writeFileSync(html, job.html)
        const loaded = cdp.once('Page.loadEventFired')
        await tab('Page.navigate', { url: pageUrl(html) })
        await loaded
        const { data } = await tab('Page.printToPDF', {
          preferCSSPageSize: true,
          printBackground: true,
          displayHeaderFooter: true,
          headerTemplate: '<span></span>',
          footerTemplate: FOOTER,
          generateTaggedPDF: true,
          generateDocumentOutline: true,
        })
        fs.writeFileSync(job.file, Buffer.from(data as string, 'base64'))
        console.log(`  ✓ ${path.relative(ROOT, job.file)} (${fileSize(job.file)})`)
      }
      await cdp.send('Browser.close').catch(() => undefined)
    } finally {
      cdp.close()
    }
  } finally {
    proc.kill()
    fs.rmSync(pages, { recursive: true, force: true })
  }
}

// ---------------------------------------------------------------------------------------------

async function build(withPdf: boolean) {
  const built: Built[] = chapters.map((chapter) => {
    if (!fs.existsSync(mdFile(chapter))) throw new Error(`No text for ${chapter.title}: run import first (data/the-father/${chapter.slug}.md)`)
    const blocks = parseMd(fs.readFileSync(mdFile(chapter), 'utf8'))
    return { chapter, blocks, words: countWords(blocks) }
  })
  fs.mkdirSync(OUT, { recursive: true })
  const keep = new Set(['index.html', pdfName(), ...chapters.flatMap((c) => [`${c.slug}.html`, pdfName(c)])])
  for (const f of fs.readdirSync(OUT)) if (/\.(html|pdf)$/.test(f) && !keep.has(f)) fs.rmSync(path.join(OUT, f))

  if (withPdf) await printPdfs(printJobs(built))
  // The pages go second so their download buttons can give each PDF's size.
  for (const b of built) fs.writeFileSync(path.join(OUT, `${b.chapter.slug}.html`), chapterPage(b))
  fs.writeFileSync(path.join(OUT, 'index.html'), indexPage(built))
  for (const b of built) console.log(`  ✓ ${BASE}/${b.chapter.slug}: ${b.chapter.title}, ${b.words} words`)
  console.log(`  ✓ ${BASE}: contents, ${chapters.length} chapters`)
}

const [command, arg] = process.argv.slice(2)
if (command === 'import' && arg) importChapters(path.resolve(arg))
else if (command === 'build') await build(arg !== '--no-pdf')
else {
  console.error('Usage: pnpm tsx scripts/the-father.ts import <folder with the .docx files> | build [--no-pdf]')
  process.exit(1)
}
