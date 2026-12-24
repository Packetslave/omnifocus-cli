import { mkdir, writeFile } from 'node:fs/promises';
import { basename, extname, resolve } from 'node:path';
import { OmniFocusCliError } from './errors.js';
import type { OmniFocus } from './omnifocus.js';
import type { TaskAttachment } from '../types.js';

/**
 * Maps each attachment index to a filename that is safe to write into one
 * directory. Attachment names sync in from other devices, so path parts are
 * stripped; OmniFocus names many screenshots "Image.png", so a shared name
 * gets its index before the extension.
 */
export function attachmentFilenames(attachments: TaskAttachment[]): Map<number, string> {
  const safe = attachments.map((a) => {
    const name = basename(a.filename.replace(/\\/g, '/'));
    return name && name !== '.' && name !== '..' ? name : `attachment-${a.index}`;
  });
  const counts = new Map<string, number>();
  for (const name of safe) counts.set(name, (counts.get(name) ?? 0) + 1);

  const result = new Map<number, string>();
  attachments.forEach((a, i) => {
    const name = safe[i];
    const ext = extname(name);
    result.set(
      a.index,
      counts.get(name) === 1 ? name : `${name.slice(0, name.length - ext.length)}-${a.index}${ext}`
    );
  });
  return result;
}

/**
 * Writes a task's attachments, or the one at `index`, into `directory`.
 * Never overwrites: a file that already exists fails the call, and files
 * written before it stay in place.
 */
export async function saveTaskAttachments(
  of: OmniFocus,
  idOrName: string,
  directory: string,
  index?: number
) {
  const { taskId, attachments } = await of.listTaskAttachments(idOrName);
  const selected = index === undefined ? attachments : attachments.filter((a) => a.index === index);
  if (index !== undefined && selected.length === 0) {
    throw new OmniFocusCliError(`Task has no attachment at index ${index}`, 404);
  }

  await mkdir(directory, { recursive: true });
  const names = attachmentFilenames(attachments);
  const saved = [];
  for (const attachment of selected) {
    // By ID, so a name shared with another task cannot switch tasks mid-loop.
    const { base64 } = await of.getTaskAttachment(taskId, attachment.index);
    const data = Buffer.from(base64, 'base64');
    if (attachment.bytes !== null && data.length !== attachment.bytes) {
      throw new OmniFocusCliError(
        `Attachment ${attachment.index} decoded to ${data.length} bytes, expected ${attachment.bytes}`,
        500
      );
    }
    const path = resolve(directory, names.get(attachment.index) as string);
    try {
      await writeFile(path, data, { flag: 'wx' });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      throw new OmniFocusCliError(`${path} already exists; choose another directory`, 409);
    }
    saved.push({ ...attachment, path });
  }
  return saved;
}
