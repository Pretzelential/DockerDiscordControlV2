import { describe, expect, it } from 'vitest';

import { demuxDockerStream, stripAnsi, toDiscordCodeBlock, toLogLines } from './logs.js';

/** Builds one multiplexed Docker log frame. */
function frame(streamType: number, text: string): Buffer {
  const payload = Buffer.from(text, 'utf8');
  const header = Buffer.alloc(8);
  header[0] = streamType;
  header.writeUInt32BE(payload.length, 4);
  return Buffer.concat([header, payload]);
}

describe('demuxDockerStream', () => {
  it('joins stdout and stderr frames in order', () => {
    const buffer = Buffer.concat([frame(1, 'out one\n'), frame(2, 'err one\n'), frame(1, 'out two\n')]);
    expect(demuxDockerStream(buffer)).toBe('out one\nerr one\nout two\n');
  });

  it('passes a raw TTY stream through untouched', () => {
    expect(demuxDockerStream(Buffer.from('plain tty output\n'))).toBe('plain tty output\n');
  });

  it('keeps the readable part of a truncated final frame', () => {
    const truncated = Buffer.concat([frame(1, 'complete\n'), Buffer.from([1, 0, 0, 0, 0, 0, 0, 99])]);
    expect(demuxDockerStream(truncated)).toContain('complete\n');
  });

  it('returns an empty string for an empty buffer', () => {
    expect(demuxDockerStream(Buffer.alloc(0))).toBe('');
  });
});

describe('stripAnsi', () => {
  it('removes colour codes but keeps the text', () => {
    expect(stripAnsi('\u001b[31mred\u001b[0m text')).toBe('red text');
  });

  it('keeps tabs and newlines while dropping other control bytes', () => {
    expect(stripAnsi('a\tb\ncd')).toBe('a\tb\ncd');
  });
});

describe('toLogLines', () => {
  it('drops blank lines and keeps only the newest', () => {
    const buffer = frame(1, 'one\n\ntwo\nthree\n');
    expect(toLogLines(buffer, 2)).toEqual(['two', 'three']);
  });

  it('normalises CRLF endings', () => {
    expect(toLogLines(Buffer.from('a\r\nb\r\n'), 10)).toEqual(['a', 'b']);
  });
});

describe('toDiscordCodeBlock', () => {
  it('wraps lines in a fence', () => {
    expect(toDiscordCodeBlock(['one', 'two'])).toBe('```\none\ntwo\n```');
  });

  it('says so explicitly when there is no output', () => {
    expect(toDiscordCodeBlock([])).toContain('no output');
  });

  it('keeps the newest lines and notes what it dropped', () => {
    const lines = Array.from({ length: 200 }, (_, index) => `line ${index} ${'x'.repeat(60)}`);
    const block = toDiscordCodeBlock(lines);

    expect(block.length).toBeLessThanOrEqual(2000);
    expect(block).toContain('earlier lines omitted');
    expect(block).toContain('line 199');
  });

  it('neutralises a fence inside a log line so it cannot break out', () => {
    const block = toDiscordCodeBlock(['before ``` after']);

    expect(block).toContain("before ''' after");
    // Only the opening and closing fences remain.
    expect(block.match(/```/g)).toHaveLength(2);
  });
});
