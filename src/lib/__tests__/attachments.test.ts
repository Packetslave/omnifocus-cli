import { afterEach, describe, expect, it } from 'bun:test';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { attachmentFilenames, saveTaskAttachments, selectAttachments } from '../attachments.js';
import { MAX_ATTACHMENT_BYTES } from '../omnifocus.js';
import { FakeFileWrapper } from './fixtures/fake-database.js';
import { fakeOmniFocus } from './fixtures/fake-omnifocus.js';

const idOf = (object: { id: { primaryKey: string } }) => object.id.primaryKey;
const bytes = (text: string) => new TextEncoder().encode(text);
const info = (index: number, filename: string) => ({ index, filename, bytes: 1 });

const directories: string[] = [];
async function scratch() {
  const directory = await mkdtemp(join(tmpdir(), 'of-attachments-'));
  directories.push(directory);
  return directory;
}
afterEach(async () => {
  await Promise.all(directories.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});

function taskWithAttachments() {
  const fake = fakeOmniFocus();
  const task = new fake.Task('Screenshots');
  task.attachments.push(
    new FakeFileWrapper('Image.png', bytes('first')),
    new FakeFileWrapper('Image.png', bytes('second!')),
    new FakeFileWrapper('Folder', null)
  );
  return { ...fake, task };
}

describe('attachmentFilenames', () => {
  it('keeps unique names and suffixes shared ones with their index', () => {
    const names = attachmentFilenames([info(0, 'Image.png'), info(1, 'Image.png'), info(2, 'a')]);
    expect([...names.entries()]).toEqual([
      [0, 'Image-0.png'],
      [1, 'Image-1.png'],
      [2, 'a'],
    ]);
  });

  it('strips path parts and names an empty or dot name by its index', () => {
    const names = attachmentFilenames([
      info(0, '../../etc/passwd'),
      info(1, '..\\evil.txt'),
      info(2, ''),
      info(3, '..'),
    ]);
    expect([...names.values()]).toEqual(['passwd', 'evil.txt', 'attachment-2', 'attachment-3']);
  });

  it('never maps two attachments to one name, ignoring case', () => {
    const names = attachmentFilenames([
      info(0, 'Image.png'),
      info(1, 'Image.png'),
      info(2, 'Image-1.png'),
      info(3, 'photo.PNG'),
      info(4, 'Photo.png'),
      info(5, 'a\u0000b'),
    ]);
    const values = [...names.values()];
    expect(new Set(values.map((v) => v.toLowerCase())).size).toBe(values.length);
    expect(names.get(2)).toBe('Image-1.png');
    expect(names.get(1)).toBe('Image-1-2.png');
    expect(names.get(5)).toBe('a_b');
  });
});

describe('task attachments', () => {
  it('lists index, filename, and size, with null for a non-file, without reading its contents', async () => {
    const { of, task } = taskWithAttachments();
    expect(await of.listTaskAttachments(idOf(task))).toEqual({
      taskId: idOf(task),
      attachments: [
        { index: 0, filename: 'Image.png', bytes: 5 },
        { index: 1, filename: 'Image.png', bytes: 7 },
        { index: 2, filename: 'Folder', bytes: null },
      ],
    });
  });

  it('reads one attachment as base64 and reports a missing or empty one', async () => {
    const { of, task } = taskWithAttachments();
    const second = await of.getTaskAttachment('Screenshots', 1);
    expect(Buffer.from(second.base64, 'base64').toString()).toBe('second!');
    await expect(of.getTaskAttachment(idOf(task), 3)).rejects.toMatchObject({ code: 'not_found' });
    await expect(of.getTaskAttachment(idOf(task), 2)).rejects.toMatchObject({ code: 'invalid' });
  });

  it('rejects an index that is not a non-negative integer before reaching OmniFocus', async () => {
    const { of, execute } = taskWithAttachments();
    for (const index of [-1, 1.5, Number.NaN]) {
      await expect(of.getTaskAttachment('Screenshots', index)).rejects.toThrow('Invalid arguments');
    }
    expect(execute).not.toHaveBeenCalled();
  });

  it('saves the selected attachment under its de-duplicated name', async () => {
    const { of } = taskWithAttachments();
    const directory = await scratch();
    const saved = await saveTaskAttachments(of, 'Screenshots', directory, 1);
    expect(saved).toEqual([
      { index: 1, filename: 'Image.png', bytes: 7, path: join(directory, 'Image-1.png') },
    ]);
    expect(await readFile(join(directory, 'Image-1.png'), 'utf8')).toBe('second!');
  });

  it('never overwrites an existing file', async () => {
    const { of } = taskWithAttachments();
    const directory = await scratch();
    await writeFile(join(directory, 'Image-0.png'), 'keep');
    await expect(saveTaskAttachments(of, 'Screenshots', directory, 0)).rejects.toMatchObject({
      statusCode: 409,
    });
    expect(await readFile(join(directory, 'Image-0.png'), 'utf8')).toBe('keep');
  });

  it('reports an index the task does not have', async () => {
    const { of } = taskWithAttachments();
    await expect(saveTaskAttachments(of, 'Screenshots', await scratch(), 9)).rejects.toMatchObject({
      statusCode: 404,
    });
  });

  it('saves every regular file, reports the rest as skipped, and leaves no temporary files', async () => {
    const { of } = taskWithAttachments();
    const directory = await scratch();
    const saved = await saveTaskAttachments(of, 'Screenshots', directory);
    expect(saved).toEqual([
      { index: 0, filename: 'Image.png', bytes: 5, path: join(directory, 'Image-0.png') },
      { index: 1, filename: 'Image.png', bytes: 7, path: join(directory, 'Image-1.png') },
      { index: 2, filename: 'Folder', bytes: null, path: null, skipped: 'no file contents' },
    ]);
    expect((await readdir(directory)).sort()).toEqual(['Image-0.png', 'Image-1.png']);
  });

  it('checks every target before fetching anything', async () => {
    const { of, execute } = taskWithAttachments();
    const directory = await scratch();
    await writeFile(join(directory, 'Image-1.png'), 'keep');
    await expect(saveTaskAttachments(of, 'Screenshots', directory)).rejects.toMatchObject({
      statusCode: 409,
    });
    expect(execute).toHaveBeenCalledTimes(1);
    expect(await readdir(directory)).toEqual(['Image-1.png']);
    expect(await readFile(join(directory, 'Image-1.png'), 'utf8')).toBe('keep');
  });

  it('does not create the directory when nothing is written', async () => {
    const { of } = taskWithAttachments();
    const directory = join(await scratch(), 'new');
    const saved = await saveTaskAttachments(of, 'Screenshots', directory, 2);
    expect(saved).toMatchObject([{ index: 2, skipped: 'no file contents' }]);
    await expect(readdir(directory)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('validates the index the same way when only listing', async () => {
    const { of, execute } = taskWithAttachments();
    for (const index of [-1, 1.5, Number.NaN]) {
      await expect(selectAttachments(of, 'Screenshots', index)).rejects.toMatchObject({
        statusCode: 400,
        message: expect.stringContaining('Invalid arguments'),
      });
    }
    expect(execute).not.toHaveBeenCalled();
    await expect(selectAttachments(of, 'Screenshots', 9)).rejects.toMatchObject({
      statusCode: 404,
    });
  });

  it('refuses an attachment too large for the bridge before fetching it', async () => {
    const { of, task } = taskWithAttachments();
    of.listTaskAttachments = async () => ({
      taskId: idOf(task),
      attachments: [{ index: 0, filename: 'big.mov', bytes: MAX_ATTACHMENT_BYTES + 1 }],
    });
    of.getTaskAttachment = async () => {
      throw new Error('fetched');
    };
    await expect(saveTaskAttachments(of, 'Screenshots', await scratch())).rejects.toMatchObject({
      statusCode: 413,
    });
  });

  it('refuses an attachment that changed between listing and reading', async () => {
    const { of } = taskWithAttachments();
    const directory = await scratch();
    of.getTaskAttachment = async (_id, index) => ({
      index,
      filename: 'Image.png',
      bytes: 3,
      base64: Buffer.from('new').toString('base64'),
    });
    await expect(saveTaskAttachments(of, 'Screenshots', directory, 0)).rejects.toMatchObject({
      statusCode: 409,
      message: expect.stringContaining('changed while saving'),
    });
    expect(await readdir(directory)).toEqual([]);
  });

  it('refuses an attachment renamed between listing and reading', async () => {
    const { of } = taskWithAttachments();
    const read = of.getTaskAttachment.bind(of);
    of.getTaskAttachment = async (id, index) => ({ ...(await read(id, index)), filename: 'x.png' });
    await expect(saveTaskAttachments(of, 'Screenshots', await scratch(), 0)).rejects.toMatchObject({
      statusCode: 409,
    });
  });

  it('reports a directory it cannot use as a CLI error', async () => {
    const { of } = taskWithAttachments();
    const file = join(await scratch(), 'plain-file');
    await writeFile(file, '');
    await expect(saveTaskAttachments(of, 'Screenshots', join(file, 'sub'))).rejects.toMatchObject({
      name: 'OmniFocusCliError',
      statusCode: 500,
      message: expect.stringContaining('ENOTDIR'),
    });
  });

  it('gives an attachment read a longer timeout and a larger output cap', async () => {
    const { of, execute } = taskWithAttachments();
    await of.getTaskAttachment('Screenshots', 0);
    // The fake's mock declares only the script; the bridge passes timeout and cap after it.
    const [, ...limits] = execute.mock.calls[0] as unknown[];
    expect(limits).toEqual([120_000, 128 * 1024 * 1024]);
  });
});
