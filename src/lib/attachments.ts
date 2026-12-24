import { basename, extname } from 'path';
import type { AttachmentInfo } from '../types.js';

/**
 * Map each attachment index to a safe, unique filename for writing into one
 * directory. OmniFocus filenames are untrusted (synced from other devices), so
 * strip any path parts; tasks often carry several "Image.png", so suffix
 * duplicates with their index.
 */
export function attachmentFilenames(attachments: AttachmentInfo[]): Map<number, string> {
  const safe = attachments.map((a) => {
    const name = basename(a.filename.replace(/\\/g, '/'));
    return name && name !== '.' && name !== '..' ? name : `attachment-${a.index}`;
  });
  const counts = new Map<string, number>();
  for (const name of safe) counts.set(name, (counts.get(name) ?? 0) + 1);

  const result = new Map<number, string>();
  attachments.forEach((a, i) => {
    const name = safe[i];
    if (counts.get(name) === 1) {
      result.set(a.index, name);
    } else {
      const ext = extname(name);
      result.set(a.index, `${name.slice(0, name.length - ext.length)}-${a.index}${ext}`);
    }
  });
  return result;
}
