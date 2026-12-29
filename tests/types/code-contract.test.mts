import type {
  CodeGitFile,
  CodeGitResponse,
} from '../../shared/plugins/code/codeContracts.ts';
import { parseCodeGit } from '../../shared/plugins/code/codeContracts.ts';

type IsUnchecked<Value> = 0 extends (1 & Value) ? true : false;
type Checked<Value extends false> = Value;

export type FileIsChecked = Checked<IsUnchecked<CodeGitFile>>;

/**
 * Примеры запускает только компилятор. Если неизвестный JSON или неверная цель
 * действия начнут приниматься без проверки, обязательный typecheck упадёт.
 */
function checkContracts(input: unknown): void {
  // @ts-expect-error Непроверенный JSON не является снимком Git.
  const unchecked: CodeGitResponse = input;
  // @ts-expect-error Статистика хранится числом, а не строкой интерфейса.
  const lines: CodeGitFile['add'] = '12';
  // @ts-expect-error Группа изменения ограничена индексом и рабочим деревом.
  const group: CodeGitFile['group'] = 'all';

  const snapshot = parseCodeGit(input);

  // @ts-expect-error Список изменений может быть пустым.
  snapshot.files[0].path.toLowerCase();

  void [unchecked, lines, group];
}

void checkContracts;
