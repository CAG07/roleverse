import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { create } from 'tar';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { fetchPf2eChunks } from './pf2e';

const spell = (name: string, license = 'ORC', remaster = true) => JSON.stringify({
  name,
  type: 'spell',
  system: {
    publication: { license, remaster },
    description: { value: 'A sufficiently long description for an ingestible spell.' },
  },
});

describe('fetchPf2eChunks', () => {
  let directory: string | undefined;

  afterEach(async () => {
    vi.unstubAllGlobals();
    if (directory) await rm(directory, { recursive: true, force: true });
    directory = undefined;
  });

  it('streams a gzipped archive and ingests only eligible entries', async () => {
    directory = await mkdtemp(join(tmpdir(), 'pf2e-test-'));
    const files: Record<string, string> = {
      'repo/packs/pf2e/spells/valid.json': spell('Valid spell'),
      'repo/packs/pf2e/conditions/valid.json': spell('Valid condition', 'OGL'),
      'repo/packs/pf2e/spells/_folders.json': spell('Folder'),
      'repo/packs/pf2e/spells/malformed.json': '{',
      'repo/packs/pf2e/spells/legacy.json': spell('Legacy', 'ORC', false),
      'repo/packs/pf2e/spells/closed.json': spell('Closed', 'Other'),
      'repo/packs/pf2e/feats/ignored.json': spell('Ignored'),
    };
    for (const [path, content] of Object.entries(files)) {
      const file = join(directory, path);
      await mkdir(dirname(file), { recursive: true });
      await writeFile(file, content);
    }

    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(
      new Response(create({ cwd: directory, gzip: true }, ['repo']))
    ));
    const progress = vi.fn();
    const chunks = [];
    for await (const chunk of fetchPf2eChunks(progress)) chunks.push(chunk);

    expect(chunks.map((chunk) => chunk.metadata.title).sort()).toEqual(['Valid condition', 'Valid spell']);
    expect(chunks.map((chunk) => chunk.metadata.category).sort()).toEqual(['condition', 'spell']);
    expect(progress.mock.calls).toEqual([[1, 2], [2, 2]]);
  });

  it('rejects an archive with no ingestible entries', async () => {
    directory = await mkdtemp(join(tmpdir(), 'pf2e-test-'));
    await writeFile(join(directory, 'empty.txt'), 'not a compendium entry');
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(
      new Response(create({ cwd: directory, gzip: true }, ['empty.txt']))
    ));

    await expect(async () => {
      for await (const _chunk of fetchPf2eChunks()) {
        // Consume the generator.
      }
    }).rejects.toThrow('PF2E tarball contained no ingestible entries');
  });
});
