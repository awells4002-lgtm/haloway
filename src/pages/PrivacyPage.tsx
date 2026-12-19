import { PRIVACY_CONTACT_EMAIL, PRIVACY_POLICY_MARKDOWN } from './privacyPolicy'

function renderInline(text: string, keyPrefix: string) {
  const nodes: Array<string | ReturnType<typeof mailtoOrStrong>> = []
  const pattern = /(\*\*[^*]+\*\*|`[^`]+`|Halowayapp@gmail\.com)/g
  let lastIndex = 0
  let match: RegExpExecArray | null
  let index = 0
  while ((match = pattern.exec(text))) {
    if (match.index > lastIndex) nodes.push(text.slice(lastIndex, match.index))
    nodes.push(mailtoOrStrong(match[0], `${keyPrefix}-${index}`))
    index += 1
    lastIndex = match.index + match[0].length
  }
  if (lastIndex < text.length) nodes.push(text.slice(lastIndex))
  return nodes
}

function mailtoOrStrong(token: string, key: string) {
  if (token === PRIVACY_CONTACT_EMAIL) {
    return (
      <a key={key} href={`mailto:${PRIVACY_CONTACT_EMAIL}`}>
        {PRIVACY_CONTACT_EMAIL}
      </a>
    )
  }
  if (token.startsWith('**') && token.endsWith('**')) {
    const inner = token.slice(2, -2)
    if (inner === PRIVACY_CONTACT_EMAIL) {
      return (
        <strong key={key}>
          <a href={`mailto:${PRIVACY_CONTACT_EMAIL}`}>{PRIVACY_CONTACT_EMAIL}</a>
        </strong>
      )
    }
    return <strong key={key}>{inner}</strong>
  }
  if (token.startsWith('`') && token.endsWith('`')) {
    return <code key={key}>{token.slice(1, -1)}</code>
  }
  return <span key={key}>{token}</span>
}

export function PrivacyPage() {
  const blocks = PRIVACY_POLICY_MARKDOWN.trim().split(/\n{2,}/)

  return (
    <div className="privacy-page">
      <div className="privacy-shell">
        <a className="privacy-back" href="/waitlist">
          ← Back to Waitlist
        </a>
        <article className="privacy-article">
          {blocks.map((block, blockIndex) => {
            if (block.startsWith('# ')) {
              return <h1 key={blockIndex}>{block.slice(2)}</h1>
            }
            if (block.startsWith('## ')) {
              return <h2 key={blockIndex}>{block.slice(3)}</h2>
            }
            const lines = block.split('\n')
            if (lines.every((line) => line.startsWith('- '))) {
              return (
                <ul key={blockIndex}>
                  {lines.map((line, lineIndex) => (
                    <li key={lineIndex}>{renderInline(line.slice(2), `${blockIndex}-${lineIndex}`)}</li>
                  ))}
                </ul>
              )
            }
            if (lines.length > 1 && lines.slice(1).every((line) => line.startsWith('- '))) {
              return (
                <div key={blockIndex}>
                  <p>{renderInline(lines[0], `${blockIndex}-lead`)}</p>
                  <ul>
                    {lines.slice(1).map((line, lineIndex) => (
                      <li key={lineIndex}>{renderInline(line.slice(2), `${blockIndex}-${lineIndex}`)}</li>
                    ))}
                  </ul>
                </div>
              )
            }
            return <p key={blockIndex}>{renderInline(block.replace(/\n/g, ' '), `${blockIndex}`)}</p>
          })}
        </article>
      </div>
    </div>
  )
}
