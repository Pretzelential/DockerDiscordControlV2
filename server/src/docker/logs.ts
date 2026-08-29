/**
 * Docker log stream handling.
 *
 * A container started without a TTY returns a *multiplexed* stream: each chunk
 * is prefixed with an 8-byte header [streamType, 0, 0, 0, size(uint32 BE)].
 * With a TTY it returns raw bytes. dockerode hands us whichever the container
 * happens to use, so we detect the framing rather than assume it.
 */

// CSI sequences (colours, cursor moves). Written with \u001b rather than a
// literal ESC byte so the source stays copy-paste safe.
const ANSI_ESCAPE = /\u001b\[[0-9;?]*[ -/]*[@-~]/g;
// Control characters that would corrupt a Discord message or a JSON payload.
const CONTROL_CHARS = /[\u0000-\u0008\u000b-\u001f\u007f]/g;

export function demuxDockerStream(buffer: Buffer): string {
  const parts: string[] = [];
  let offset = 0;
  let sawFrame = false;

  while (offset + 8 <= buffer.length) {
    const streamType = buffer[offset]!;
    const headerLooksValid =
      streamType <= 2 &&
      buffer[offset + 1] === 0 &&
      buffer[offset + 2] === 0 &&
      buffer[offset + 3] === 0;

    if (!headerLooksValid) break;

    const size = buffer.readUInt32BE(offset + 4);
    if (offset + 8 + size > buffer.length) break;

    parts.push(buffer.toString('utf8', offset + 8, offset + 8 + size));
    offset += 8 + size;
    sawFrame = true;
  }

  // No valid header at position 0 means this was a raw (TTY) stream.
  if (!sawFrame) return buffer.toString('utf8');

  // A truncated final frame still carries useful text.
  if (offset < buffer.length) parts.push(buffer.toString('utf8', offset));

  return parts.join('');
}

export function stripAnsi(text: string): string {
  return text.replace(ANSI_ESCAPE, '').replace(CONTROL_CHARS, '');
}

/** Normalises a raw log payload into clean, bounded lines. */
export function toLogLines(buffer: Buffer, maxLines: number): string[] {
  const text = stripAnsi(demuxDockerStream(buffer)).replace(/\r\n?/g, '\n');
  const lines = text.split('\n').filter((line) => line.trim() !== '');
  return lines.slice(-maxLines);
}

/**
 * Fits log lines into a Discord code block. Discord hard-caps a message at 2000
 * characters; we keep the newest lines and drop from the top.
 */
export function toDiscordCodeBlock(lines: string[], budget = 1900): string {
  const kept: string[] = [];
  let used = 0;

  for (let index = lines.length - 1; index >= 0; index -= 1) {
    // A log line containing ``` would otherwise break out of the code fence.
    const line = lines[index]!.slice(0, 500).replaceAll('```', "'''");
    if (used + line.length + 1 > budget) break;
    kept.unshift(line);
    used += line.length + 1;
  }

  if (kept.length === 0) return '```\n(no output)\n```';
  const omitted = lines.length - kept.length;
  const header = omitted > 0 ? `… ${omitted} earlier line${omitted === 1 ? '' : 's'} omitted\n` : '';
  return `\`\`\`\n${header}${kept.join('\n')}\n\`\`\``;
}
