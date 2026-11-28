import { parse, stringify, type ScalarTag } from '../../server/node_modules/yaml/dist/index.js';

const runtimeExpression: ScalarTag = {
  tag: 'tag:yaml.org,2002:js',
  resolve: (expression) => ({ __jsExpr: expression }),
  identify: (value) => typeof value === 'object' && value !== null
    && '__jsExpr' in value && typeof value.__jsExpr === 'string',
  stringify: (node) => JSON.stringify((node.value as { __jsExpr: string }).__jsExpr),
};

/**
 * Читает overlay Harness и сохраняет !js как данные для сверки в тестах.
 * Сериализация восстанавливает тег без выполнения выражения.
 */
export const runtimeYaml = {
  load: (source: string) => parse(source, { customTags: [runtimeExpression] }),
  dump: (value: unknown) => stringify(value, { customTags: [runtimeExpression] }),
};
