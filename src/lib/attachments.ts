import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { copyFile, link, lstat, mkdir, unlink, writeFile } from 'node:fs/promises';
import { basename, extname, join, resolve } from 'node:path';
import { OmniFocusCliError } from './errors.js';
import { attachmentReference, parseArguments } from './mutations.js';
import { MAX_ATTACHMENT_BYTES, type OmniFocus } from './omnifocus.js';
import type { TaskAttachment } from '../types.js';

/** Case-insensitive, as the default APFS volume compares names. */
const nameKey = (name: string) => name.normalize('NFC').toLowerCase();

/**
 * Maps each attachment index to a filename that is safe to write into one
 * directory. Attachment names sync in from other devices, so path parts and
 * control characters are removed; OmniFocus names many screenshots
 * "Image.png", so a name that repeats (ignoring case) gets its index before
 * the extension, and a suffixed name that is still taken gets another.
 */
export function attachmentFilenames(attachments: TaskAttachment[]): Map<number, string> {
  const safe = attachments.map((a) => {
    // oxlint-disable-next-line no-control-regex -- stripping control characters is the point
    const name = basename(a.filename.replace(/\\/g, '/')).replace(/[\u0000-\u001f\u007f:]/g, '_');
    return name && name !== '.' && name !== '..' ? name : `attachment-${a.index}`;
  });
  const counts = new Map<string, number>();
  for (const name of safe) counts.set(nameKey(name), (counts.get(nameKey(name)) ?? 0) + 1);

  const used = new Set<string>();
  const result = new Map<number, string>();
  attachments.forEach((a, i) => {
    const name = safe[i];
    const ext = extname(name);
    const stem = name.slice(0, name.length - ext.length);
    let candidate = counts.get(nameKey(name)) === 1 ? name : `${stem}-${a.index}${ext}`;
    for (
      let n = 2;
      used.has(nameKey(candidate)) || (candidate !== name && counts.has(nameKey(candidate)));
      n++
    ) {
      candidate = `${stem}-${a.index}-${n}${ext}`;
    }
    used.add(nameKey(candidate));
    result.set(a.index, candidate);
  });
  return result;
}

/** A task's attachments, or the one at `index`, which must exist. */
export async function selectAttachments(of: OmniFocus, idOrName: string, index?: number) {
  if (index !== undefined) parseArguments(attachmentReference, { idOrName, index });
  const { taskId, attachments } = await of.listTaskAttachments(idOrName);
  const selected = index === undefined ? attachments : attachments.filter((a) => a.index === index);
  if (index !== undefined && selected.length === 0) {
    throw new OmniFocusCliError(`Task has no attachment at index ${index}`, 404);
  }
  return { taskId, attachments, selected };
}

async function exists(path: string): Promise<boolean> {
  try {
    await lstat(path);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  }
}

/**
 * Writes all of `data` under a temporary name, then links it into place, never
 * replacing a file. Volumes without hard links (exFAT, many SMB shares) get an
 * exclusive copy instead. The temporary file is removed on every path except
 * the process being killed mid-write.
 */
async function writeNew(path: string, data: Buffer): Promise<void> {
  const temporary = join(resolve(path, '..'), `.of-attachment-${randomUUID()}.partial`);
  try {
    await writeFile(temporary, data, { flag: 'wx' });
    try {
      await link(temporary, path);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== 'ENOTSUP' && code !== 'EPERM' && code !== 'EXDEV') throw error;
      await copyFile(temporary, path, constants.COPYFILE_EXCL);
    }
  } finally {
    await unlink(temporary).catch(() => {});
  }
}

const savedNote = (saved: number) =>
  saved > 0 ? ` ${saved} earlier attachment(s) were saved.` : '';

function writeFailure(path: string, error: unknown, saved: number): OmniFocusCliError {
  const code = (error as NodeJS.ErrnoException).code;
  const already = savedNote(saved);
  if (code === 'EEXIST') {
    return new OmniFocusCliError(`${path} already exists; nothing was overwritten.${already}`, 409);
  }
  return new OmniFocusCliError(
    `Could not write ${path}: ${(error as Error).message}.${already}`,
    500
  );
}

/**
 * Writes a task's attachments, or the one at `index`, into `directory`.
 * Attachments without file contents (a directory wrapper) are reported as
 * skipped. Never overwrites: every target is checked before anything is
 * fetched, and each file is linked into place only once it is fully written.
 */
export async function saveTaskAttachments(
  of: OmniFocus,
  idOrName: string,
  directory: string,
  index?: number
) {
  if (directory.trim() === '') throw new OmniFocusCliError('--save needs a directory', 400);
  const { taskId, attachments, selected } = await selectAttachments(of, idOrName, index);
  const names = attachmentFilenames(attachments);
  const plan = selected.map((attachment) => ({
    attachment,
    path: resolve(directory, names.get(attachment.index) as string),
  }));

  const writable = plan.filter(({ attachment }) => attachment.bytes !== null);
  for (const { attachment, path } of writable) {
    if ((attachment.bytes as number) > MAX_ATTACHMENT_BYTES) {
      throw new OmniFocusCliError(
        `Attachment ${attachment.index} is ${attachment.bytes} bytes; the bridge carries at most ${MAX_ATTACHMENT_BYTES}`,
        413
      );
    }
    let taken: boolean;
    try {
      taken = await exists(path);
    } catch (error) {
      throw writeFailure(path, error, 0);
    }
    if (taken) throw writeFailure(path, { code: 'EEXIST' }, 0);
  }
  if (writable.length > 0) {
    try {
      await mkdir(directory, { recursive: true });
    } catch (error) {
      throw writeFailure(directory, error, 0);
    }
  }

  const results = [];
  let saved = 0;
  for (const { attachment, path } of plan) {
    if (attachment.bytes === null) {
      results.push({ ...attachment, path: null, skipped: 'no file contents' });
      continue;
    }
    // By ID, so a name shared with another task cannot switch tasks mid-loop.
    let fetched: Awaited<ReturnType<OmniFocus['getTaskAttachment']>>;
    try {
      fetched = await of.getTaskAttachment(taskId, attachment.index);
    } catch (error) {
      if (error instanceof Error) error.message += savedNote(saved);
      throw error;
    }
    const data = Buffer.from(fetched.base64, 'base64');
    if (fetched.filename !== attachment.filename || data.length !== attachment.bytes) {
      throw new OmniFocusCliError(
        `Attachment ${attachment.index} changed while saving (now ${fetched.filename}, ${data.length} bytes); run it again.${savedNote(saved)}`,
        409
      );
    }
    try {
      await writeNew(path, data);
    } catch (error) {
      throw writeFailure(path, error, saved);
    }
    saved++;
    results.push({ ...attachment, path });
  }
  return results;
}
