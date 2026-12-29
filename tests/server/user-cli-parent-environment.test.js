import assert from 'node:assert/strict';
import test from 'node:test';

import { packagedChildEnvironment } from '../../shared/node/packagedEnvironment.ts';

test('parent protocol сохраняет исходный PATH/prefix между двумя запусками комплекта', () => {
  const parent = {
    PATH: '/custom/bin:/usr/bin:/bin',
    NPM_CONFIG_PREFIX: '/custom/npm',
    PRIVATE_API_TOKEN: 'не переносить в протокол',
  };
  const first = packagedChildEnvironment({
    env: parent,
    node: '/R/runtime/node/bin/node',
    home: '/fixture/home',
  });

  assert.equal(typeof first.GRIGDESK_USER_CLI_PARENT_V1, 'string');
  assert.deepEqual(JSON.parse(first.GRIGDESK_USER_CLI_PARENT_V1), {
    version: 1,
    path: parent.PATH,
    npmPrefixLower: null,
    npmPrefixUpper: '/custom/npm',
  });

  const second = packagedChildEnvironment({
    env: first,
    node: '/R/runtime/node/bin/node',
    home: '/fixture',
  });

  assert.equal(second.GRIGDESK_USER_CLI_PARENT_V1, first.GRIGDESK_USER_CLI_PARENT_V1);
  assert.equal(second.npm_config_prefix, '/custom/npm');
  assert.equal(parent.NPM_CONFIG_PREFIX, '/custom/npm');
});
