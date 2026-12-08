import { describe, expect, it } from 'vitest';
import {
  buildQuoteSnippet,
  findQuotedMessageId,
  formatMessagePreview,
  formatQuotedMessage,
  MAX_QUOTE_SNIPPET_LEN,
  parseQuotedMessage,
} from '../core/quote-utils';
import type { ChatMessage } from '../core/types';

function makeMsg(id: string, text: string): ChatMessage {
  return {
    id,
    sessionId: 'sess-1',
    direction: 'in',
    text,
    timestamp: 1000,
    status: 'received',
    ratchetCount: 1,
  };
}

describe('quote-utils', () => {
  describe('formatQuotedMessage', () => {
    it('formats a standard plain-text quote without local alias', () => {
      const wire = formatQuotedMessage('Meet at sector 9', 'On my way');
      expect(wire).toBe('> Meet at sector 9\n\nOn my way');
    });

    it('collapses newlines and repeated whitespace into single spaces', () => {
      const wire = formatQuotedMessage('Line one\n\n  line   two\t\tthree  ', 'Ack');
      expect(wire).toBe('> Line one line two three\n\nAck');
    });

    it('truncates long quotes over 120 characters and appends ellipsis', () => {
      const longText = 'A'.repeat(150);
      const wire = formatQuotedMessage(longText, 'Got it');
      const parsed = parseQuotedMessage(wire);
      expect(parsed.quote).toBe(`${'A'.repeat(MAX_QUOTE_SNIPPET_LEN)}…`);
      expect(parsed.body).toBe('Got it');
    });

    it('strips existing leading quote so nested > > quotes are never created', () => {
      const previousReply = '> Original question\n\nHere is my answer';
      const wire = formatQuotedMessage(previousReply, 'Thanks for answering');
      expect(wire).toBe('> Here is my answer\n\nThanks for answering');
      expect(wire.startsWith('> >')).toBe(false);
    });
  });

  describe('parseQuotedMessage', () => {
    it('parses a valid leading quote and preserves multiline body', () => {
      const res = parseQuotedMessage('> Check the logs\n\nLine 1\nLine 2');
      expect(res).toEqual({
        quote: 'Check the logs',
        body: 'Line 1\nLine 2',
      });
    });

    it('returns quote: null for plain text without leading quote', () => {
      expect(parseQuotedMessage('Regular message')).toEqual({
        quote: null,
        body: 'Regular message',
      });
    });

    it('returns quote: null for single-line > text without blank line separator', () => {
      expect(parseQuotedMessage('> just a greentext line')).toEqual({
        quote: null,
        body: '> just a greentext line',
      });
      expect(parseQuotedMessage('> line 1\nline 2')).toEqual({
        quote: null,
        body: '> line 1\nline 2',
      });
    });

    it('rejects multiline quote headers before the blank line separator', () => {
      const raw = '> first line\nsecond line\n\nactual body';
      expect(parseQuotedMessage(raw)).toEqual({
        quote: null,
        body: raw,
      });
    });
  });

  describe('findQuotedMessageId', () => {
    it('finds the nearest preceding matching message and ignores later ones', () => {
      const messages = [
        makeMsg('m1', 'Deploy ready'),
        makeMsg('m2', 'Deploy ready for staging'),
        makeMsg('m3', '> Deploy ready\n\nConfirmed'),
        makeMsg('m4', 'Deploy ready again later'),
      ];

      // Nearest preceding match for m3 is m2 (not m1, and never m4)
      expect(findQuotedMessageId(messages, 'm3', 'Deploy ready')).toBe('m2');
      // For m1 there are no preceding messages
      expect(findQuotedMessageId(messages, 'm1', 'Deploy ready')).toBeNull();
    });

    it('matches truncated snippets ending with ellipsis against original multiline message', () => {
      const original = `First line\n${'x'.repeat(130)}`;
      const snippet = buildQuoteSnippet(original);
      const messages = [
        makeMsg('m1', original),
        makeMsg('m2', `> ${snippet}\n\nNoted`),
      ];

      expect(findQuotedMessageId(messages, 'm2', snippet)).toBe('m1');
    });

    it('matches against the body of a previous reply message', () => {
      const messages = [
        makeMsg('m1', 'Question'),
        makeMsg('m2', '> Question\n\nSpecific answer'),
        makeMsg('m3', '> Specific answer\n\nFollow-up'),
      ];

      expect(findQuotedMessageId(messages, 'm3', 'Specific answer')).toBe('m2');
    });

    it('returns null when no preceding message matches', () => {
      const messages = [
        makeMsg('m1', 'Something else'),
        makeMsg('m2', '> Missing original\n\nReply'),
      ];
      expect(findQuotedMessageId(messages, 'm2', 'Missing original')).toBeNull();
    });
  });

  describe('formatMessagePreview', () => {
    it('formats quoted replies cleanly for channel list previews', () => {
      expect(formatMessagePreview('> Old text\n\nNew reply')).toBe('↩ New reply');
      expect(formatMessagePreview('Plain preview')).toBe('Plain preview');
    });
  });
});
