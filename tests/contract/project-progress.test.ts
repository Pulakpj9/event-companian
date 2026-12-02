import { mkdtemp, rmdir, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import Fastify from 'fastify';
import { expect, it } from 'vitest';
import { registerProjectProgress } from '../../src/platform/project-progress.js';

it('rereads valid tracker edits and recovers from an invalid file without restarting', async () => {
  const root = await mkdtemp(join(tmpdir(), 'companion-progress-'));
  const source = join(root, 'tracker.json');
  const app = Fastify();
  const path = '/api/v1/project-progress';
  const phases = [{ id: 'foundation', name: 'Foundation' }];
  const task = { id: 'verify', phase: 'foundation', title: 'Verify the dashboard', status: 'in_progress', summary: 'Review the tracker.' };
  const save = (tasks: unknown[]) => writeFile(source, JSON.stringify({ phases, tasks }));
  try {
    await app.register(registerProjectProgress, { directory: pathToFileURL(root + sep) });
    await save([task]);
    const initial = await app.inject(path);
    expect(initial.statusCode).toBe(200);
    expect(initial.headers['cache-control']).toBe('no-store');
    expect(initial.json()).toEqual({ phases, tasks: [task] });
    const changed = { ...task, status: 'completed', title: 'Dashboard verified' };
    const added = { ...task, id: 'deploy', status: 'pending', title: 'Deploy the dashboard' };
    await save([changed, added]);
    expect((await app.inject(path)).json()).toEqual({ phases, tasks: [changed, added] });

    await save([{ ...task, phase: 'missing' }]);
    const invalid = await app.inject(path);
    expect(invalid.statusCode).toBe(503);
    expect(invalid.json()).toEqual({ message: 'Progress tracker unavailable.' });
    await save([task, task]);
    expect((await app.inject(path)).statusCode).toBe(503);
    await save([]);
    expect((await app.inject(path)).json()).toEqual({ phases, tasks: [] });
    expect((await app.inject('/project-progress')).statusCode).toBe(503);
  } finally {
    await app.close();
    await unlink(source).catch(error => { if (error.code !== 'ENOENT') throw error; });
    await rmdir(root);
  }
});
