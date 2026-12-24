import { describe, expect, it } from 'bun:test';
import { fakeOmniFocus } from './fixtures/fake-omnifocus.js';

const idOf = (object: { id: { primaryKey: string } }) => object.id.primaryKey;
const namesOf = (list: { name: string }[]) => list.map((item) => item.name);

function inboxGroup() {
  const fake = fakeOmniFocus();
  const group = new fake.Task('Work');
  const first = new fake.Task('First', group);
  new fake.Task('Grandchild', first);
  new fake.Task('Done', group).markComplete(null);
  new fake.Task('Second', group);
  new fake.Task('Elsewhere');
  return { ...fake, group, first };
}

describe('listing an action group', () => {
  it('lists direct children in order, leaving out finished ones unless asked', async () => {
    const { of, group } = inboxGroup();
    expect(namesOf(await of.listTasks({ parent: 'Work' }))).toEqual(['First', 'Second']);
    expect(namesOf(await of.listTasks({ parent: idOf(group), includeCompleted: true }))).toEqual([
      'First',
      'Done',
      'Second',
    ]);
  });

  it('lists a project root task as its top-level tasks', async () => {
    const { of, Project, Task } = fakeOmniFocus();
    const project = new Project('Home');
    const top = new Task('Top', project);
    new Task('Nested', top);
    expect(namesOf(await of.listTasks({ parent: idOf(project) }))).toEqual(['Top']);
  });

  it('refuses parent with project, and a missing parent', async () => {
    const { of, Project } = inboxGroup();
    new Project('Home');
    await expect(of.listTasks({ parent: 'Work', project: 'Home' })).rejects.toMatchObject({
      code: 'invalid',
    });
    await expect(of.listTasks({ parent: 'Nope' })).rejects.toMatchObject({ code: 'not_found' });
  });
});

describe('deleting an action group', () => {
  it('refuses a task with subtasks, completed ones included, unless forced', async () => {
    const { of, group, first } = inboxGroup();
    await expect(of.deleteTask('Work')).rejects.toMatchObject({
      code: 'invalid',
      changes: 'none',
      message: expect.stringContaining('has 3 subtasks'),
    });
    await expect(of.deleteTask(idOf(first))).rejects.toMatchObject({ code: 'invalid' });
    expect((await of.getTask(idOf(group))).childTaskIds).toHaveLength(3);

    expect(await of.deleteTask('Work', { force: true })).toMatchObject({ deleted: true });
    expect(namesOf(await of.listTasks({ includeCompleted: true }))).toEqual(['Elsewhere']);
  });

  it('deletes a leaf task without force', async () => {
    const { of } = inboxGroup();
    expect(await of.deleteTask('Elsewhere')).toMatchObject({ deleted: true, name: 'Elsewhere' });
  });
});
