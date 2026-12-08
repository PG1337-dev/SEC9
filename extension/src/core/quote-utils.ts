import type { ChatMessage } from './types';

export const MAX_QUOTE_SNIPPET_LEN = 120;

export interface ParsedQuotedMessage {
  quote: string | null;
  body: string;
}

/**
 * Parses a plain-text message with an optional leading single-line quote:
 * `> <snippet>\n\n<body>`
 * Strictly plain-text, linear-time string operations (zero regex / ReDoS risk).
 */
export function parseQuotedMessage(rawText: string): ParsedQuotedMessage {
  if (!rawText.startsWith('> ')) {
    return { quote: null, body: rawText };
  }

  const sepIdx = rawText.indexOf('\n\n');
  if (sepIdx === -1) {
    return { quote: null, body: rawText };
  }

  const firstLine = rawText.slice(0, sepIdx);
  if (firstLine.includes('\n') || firstLine.includes('\r')) {
    return { quote: null, body: rawText };
  }

  const quote = firstLine.slice(2).trim();
  const body = rawText.slice(sepIdx + 2);
  if (!quote || !body) {
    return { quote: null, body: rawText };
  }

  return { quote, body };
}

/**
 * Extracts and normalizes a single-line quote snippet (max 120 chars + `…`).
 * Strips any existing leading quote from `sourceText` to prevent nested `> >` quotes.
 */
export function buildQuoteSnippet(sourceText: string): string {
  const { body } = parseQuotedMessage(sourceText);
  const collapsed = body.replace(/\s+/g, ' ').trim();
  if (collapsed.length <= MAX_QUOTE_SNIPPET_LEN) {
    return collapsed;
  }
  return `${collapsed.slice(0, MAX_QUOTE_SNIPPET_LEN).trimEnd()}…`;
}

/**
 * Formats a wire-compatible plain-text reply with leading quote (`> <snippet>\n\n<body>`).
 * Never includes local peer aliases so no local metadata leaks over the wire.
 */
export function formatQuotedMessage(quoteSourceText: string, replyBody: string): string {
  const snippet = buildQuoteSnippet(quoteSourceText);
  if (!snippet) {
    return replyBody;
  }
  return `> ${snippet}\n\n${replyBody}`;
}

/**
 * Finds the nearest preceding message (strictly before `currentMsgId`) whose
 * normalized body starts with `quoteSnippet` (ignoring trailing `…`).
 */
export function findQuotedMessageId(
  messages: ChatMessage[],
  currentMsgId: string,
  quoteSnippet: string,
): string | null {
  const currentIdx = messages.findIndex((m) => m.id === currentMsgId);
  if (currentIdx <= 0) return null;

  const trimmed = quoteSnippet.trim();
  const needle = trimmed.endsWith('…') ? trimmed.slice(0, -1).trim() : trimmed;
  if (!needle) return null;

  for (let i = currentIdx - 1; i >= 0; i--) {
    const candidateBody = parseQuotedMessage(messages[i].text)
      .body.replace(/\s+/g, ' ')
      .trim();
    if (candidateBody.startsWith(needle)) {
      return messages[i].id;
    }
  }

  return null;
}

/**
 * Builds a clean single-line preview for channel list rows.
 */
export function formatMessagePreview(rawText: string, maxLen = 64): string {
  const parsed = parseQuotedMessage(rawText);
  const base = parsed.quote ? `↩ ${parsed.body}` : rawText;
  return base.replace(/\s+/g, ' ').trim().slice(0, maxLen);
}
