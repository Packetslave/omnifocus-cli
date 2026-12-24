import { describe, it, expect } from 'vitest';
import { attachmentFilenames } from '../attachments.js';
import { OmniFocus } from '../omnifocus.js';

const info = (index: number, filename: string) => ({ index, filename, bytes: 1 });

describe('attachmentFilenames', () => {
  it('keeps unique names as-is', () => {
    const names = attachmentFilenames([info(0, 'a.png'), info(1, 'b.pdf')]);
    expect([...names.values()]).toEqual(['a.png', 'b.pdf']);
  });

  it('suffixes duplicate names with their index', () => {
    const names = attachmentFilenames([info(0, 'Image.png'), info(1, 'Image.png'), info(2, 'x')]);
    expect(names.get(0)).toBe('Image-0.png');
    expect(names.get(1)).toBe('Image-1.png');
    expect(names.get(2)).toBe('x');
  });

  it('strips path components and falls back for empty or dot names', () => {
    const names = attachmentFilenames([
      info(0, '../../etc/passwd'),
      info(1, '..\\evil.txt'),
      info(2, ''),
      info(3, '..'),
    ]);
    expect(names.get(0)).toBe('passwd');
    expect(names.get(1)).toBe('evil.txt');
    expect(names.get(2)).toBe('attachment-2');
    expect(names.get(3)).toBe('attachment-3');
  });
});

describe('attachment scripts', () => {
  function capture() {
    const of = new OmniFocus();
    const calls: { script: string; timeout?: number; maxBuffer?: number }[] = [];
    (
      of as unknown as {
        executeJXA: (s: string, t?: number, m?: number) => Promise<string>;
      }
    ).executeJXA = async (script, timeout, maxBuffer) => {
      calls.push({ script, timeout, maxBuffer });
      return '{}';
    };
    return { of, calls };
  }

  it('task view reports attachment metadata', async () => {
    const { of, calls } = capture();
    await of.getTask('x');
    expect(calls[0].script).toContain('task.attachments.map');
  });

  it('fetches one attachment as base64 with a raised buffer', async () => {
    const { of, calls } = capture();
    await of.getTaskAttachment('x', 2);
    expect(calls[0].script).toContain('task.attachments[2]');
    expect(calls[0].script).toContain('toBase64()');
    expect(calls[0].maxBuffer).toBeGreaterThan(10 * 1024 * 1024);
  });

  it('rejects a non-integer index before building a script', async () => {
    const { of, calls } = capture();
    await expect(of.getTaskAttachment('x', Number.NaN)).rejects.toThrow('non-negative integer');
    await expect(of.getTaskAttachment('x', -1)).rejects.toThrow('non-negative integer');
    expect(calls).toHaveLength(0);
  });
});
