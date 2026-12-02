import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { buildRouteAgentContext } from '../../server/src/modules/routes/routeAgentContext.ts';
import { readRouteAuthoringSnapshot } from '../../server/src/modules/routes/authoringSnapshot.ts';
import { DraftStore } from '../../server/src/modules/routes/draftStore.ts';
import { prepareDraftCatalog } from '../../server/src/modules/routes/publicationService.ts';
import { RoutesStore } from '../../server/src/modules/routes/store.ts';
import { makeDraft } from '../fixtures/routes-editor.mjs';

test('Контекст различает файловый current и авторский снимок редактора', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'grigdesk-route-agent-'));
  const config = {
    profilesDir: path.join(root, 'profiles'),
    routesDir: path.join(root, 'routes'),
    routesAuthoringDir: path.join(root, 'authoring'),
    factoryHome: path.resolve('engine'),
    factoryBin: path.resolve('bin/factory'),
    factoryEngineProtocol: 'go-v1',
  };
  const profile = 'sample';
  const profileDir = path.join(config.profilesDir, profile);
  const prefs = { read: () => ({ projects: { sample: {} } }) };
  const routesStore = new RoutesStore({ baseDir: config.routesDir });
  const authoring = new DraftStore({ baseDir: config.routesAuthoringDir, routesStore });
  const sample = makeDraft();

  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(path.join(profileDir, 'routes'), { recursive: true });
  await writeFile(path.join(profileDir, 'graph.json'), '{}');
  await writeFile(path.join(profileDir, 'profile.sh'), 'PROFILE_TRIAGE_ROUTES="normal:light=quick"\n');
  await writeFile(path.join(profileDir, 'routes', 'editor-capabilities.json'), JSON.stringify({
    schema: 1,
    commands: [{
      id: 'project-check',
      label: 'Проверка',
      filesystem: ['state-only'],
    }],
    contextSections: [],
  }));

  const prepared = await prepareDraftCatalog(routesStore, sample);
  const hash = prepared.catalogHash;

  await routesStore.compareAndSwapCurrent(profile, hash);

  const script = await buildRouteAgentContext(profile, config, prefs);
  const source = await readRouteAuthoringSnapshot(routesStore, profile, hash);

  assert.equal(script.source.mode, 'profile-script');
  assert.equal(script.currentCatalogHash, hash);
  assert.deepEqual(script.snapshot, source);
  assert.deepEqual(script.capabilities.externalRouteIds, ['quick']);
  assert.equal(script.capabilities.capabilities.commands[0].id, 'project-check');
  assert.equal(script.profileConfig.find((item) => item.name === 'PROFILE_TRIAGE_ROUTES').value,
    'normal:light=quick');
  assert.ok(script.docs.every((file) => path.isAbsolute(file)));
  assert.ok(path.isAbsolute(script.routesCli));

  await routesStore.switchEditorSource(profile, {
    mode: 'editor',
    expectedSourceRevision: 0,
    expectedCatalogHash: hash,
  });

  const create = () => authoring.create(profile, {
    title: 'Новое ревью',
    baseCatalogHash: hash,
    baseSourceRevision: 1,
    reuseOpen: true,
    document: source,
  });
  const drafts = await Promise.all([create(), create()]);
  const editor = await buildRouteAgentContext(profile, config, prefs);

  assert.equal(drafts[0].id, drafts[1].id);
  assert.equal(editor.source.mode, 'editor');
  assert.equal(editor.currentCatalogHash, hash);
  assert.deepEqual(editor.snapshot, drafts[0]);
});
