import { afterEach, describe, expect, it } from 'bun:test';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { attachmentFilenames, saveTaskAttachments } from '../attachments.js';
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
});

describe('task attachments', () => {
  it('lists index, filename, and size, with null for a wrapper without contents', async () => {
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
});
