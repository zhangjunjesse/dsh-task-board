/**
 * A minimal Markdown renderer for task notes.
 *
 * Deliberately hand-written and tiny rather than a dependency: the client
 * bundle may only `require` the shell's seed modules, so any real Markdown
 * library would have to be inlined whole into every page load to render what
 * amounts to a few paragraphs in a side drawer.
 *
 * Everything is emitted as React elements and text nodes — `innerHTML` and
 * `dangerouslySetInnerHTML` are never used, so note content cannot inject
 * markup into the shell. Links are additionally restricted to http(s) and open
 * with `noopener noreferrer`.
 *
 * Supported: ATX headings, fenced code, blockquotes, unordered/ordered lists,
 * horizontal rules, paragraphs; inline code, bold, italic and links. Anything
 * else renders as its literal text, which is the right failure mode for notes.
 */
import React from 'react'

/** Only these schemes may become a real anchor. */
function safeHref(href: string): string | null {
  const trimmed = href.trim()
  return /^https?:\/\//i.test(trimmed) ? trimmed : null
}

/**
 * Split one line into inline spans.
 *
 * The pattern is matched in a single pass so a `**bold**` inside backticks stays
 * literal: inline code is the first alternative and therefore wins.
 */
function renderInline(text: string, keyPrefix: string): React.ReactNode[] {
  const nodes: React.ReactNode[] = []
  const pattern = /(`[^`]+`)|(\*\*[^*]+\*\*)|(\*[^*]+\*)|(\[[^\]]+\]\([^)\s]+\))/g
  let last = 0
  let match: RegExpExecArray | null
  let index = 0
  while ((match = pattern.exec(text)) !== null) {
    if (match.index > last) nodes.push(text.slice(last, match.index))
    const token = match[0]
    const key = `${keyPrefix}-i${index}`
    index += 1
    if (token.startsWith('`')) {
      nodes.push(<code key={key}>{token.slice(1, -1)}</code>)
    } else if (token.startsWith('**')) {
      nodes.push(<strong key={key}>{token.slice(2, -2)}</strong>)
    } else if (token.startsWith('*')) {
      nodes.push(<em key={key}>{token.slice(1, -1)}</em>)
    } else {
      const split = token.indexOf('](')
      const label = token.slice(1, split)
      const href = safeHref(token.slice(split + 2, -1))
      nodes.push(href === null
        ? <span key={key}>{token}</span>
        : <a key={key} className="tb-link" href={href} target="_blank" rel="noopener noreferrer">{label}</a>)
    }
    last = match.index + token.length
  }
  if (last < text.length) nodes.push(text.slice(last))
  return nodes
}

/** Render a Markdown document as React nodes inside a `.tb-md` container. */
export function Markdown({ text }: { text: string }): React.ReactElement {
  const lines = text.replace(/\r\n/g, '\n').split('\n')
  const blocks: React.ReactNode[] = []
  let paragraph: string[] = []
  let key = 0

  const flushParagraph = (): void => {
    if (paragraph.length === 0) return
    const body = paragraph.join(' ')
    blocks.push(<p key={`p${key++}`}>{renderInline(body, `p${key}`)}</p>)
    paragraph = []
  }

  for (let cursor = 0; cursor < lines.length; cursor += 1) {
    const line = lines[cursor] ?? ''

    if (line.trim() === '') { flushParagraph(); continue }

    // Fenced code: consume until the closing fence or the end of the document.
    if (line.trimStart().startsWith('```')) {
      flushParagraph()
      const body: string[] = []
      cursor += 1
      while (cursor < lines.length && !(lines[cursor] ?? '').trimStart().startsWith('```')) {
        body.push(lines[cursor] ?? '')
        cursor += 1
      }
      blocks.push(<pre key={`c${key++}`}><code>{body.join('\n')}</code></pre>)
      continue
    }

    const heading = /^(#{1,3})\s+(.*)$/.exec(line)
    if (heading !== null) {
      flushParagraph()
      const depth = (heading[1] ?? '#').length
      const content = renderInline(heading[2] ?? '', `h${key}`)
      const tag = depth === 1 ? 'h1' : depth === 2 ? 'h2' : 'h3'
      blocks.push(React.createElement(tag, { key: `h${key++}` }, content))
      continue
    }

    if (/^\s*(-{3,}|\*{3,})\s*$/.test(line)) {
      flushParagraph()
      blocks.push(<hr key={`r${key++}`} />)
      continue
    }

    if (line.trimStart().startsWith('> ')) {
      flushParagraph()
      const quoted: string[] = []
      while (cursor < lines.length && (lines[cursor] ?? '').trimStart().startsWith('> ')) {
        quoted.push((lines[cursor] ?? '').trimStart().slice(2))
        cursor += 1
      }
      cursor -= 1
      blocks.push(<blockquote key={`q${key++}`}>{renderInline(quoted.join(' '), `q${key}`)}</blockquote>)
      continue
    }

    const bullet = /^\s*[-*+]\s+/.test(line)
    const numbered = /^\s*\d+[.)]\s+/.test(line)
    if (bullet || numbered) {
      flushParagraph()
      const items: string[] = []
      const matches = (candidate: string): boolean =>
        bullet ? /^\s*[-*+]\s+/.test(candidate) : /^\s*\d+[.)]\s+/.test(candidate)
      while (cursor < lines.length && matches(lines[cursor] ?? '')) {
        items.push((lines[cursor] ?? '').replace(bullet ? /^\s*[-*+]\s+/ : /^\s*\d+[.)]\s+/, ''))
        cursor += 1
      }
      cursor -= 1
      const listKey = key++
      const children = items.map((item, position) => (
        <li key={`l${listKey}-${position}`}>{renderInline(item, `l${listKey}-${position}`)}</li>
      ))
      blocks.push(React.createElement(bullet ? 'ul' : 'ol', { key: `list${listKey}` }, children))
      continue
    }

    paragraph.push(line.trim())
  }
  flushParagraph()

  return <div className="tb-md">{blocks}</div>
}
