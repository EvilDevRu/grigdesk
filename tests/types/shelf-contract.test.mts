import type { ShelfEntry, ShelfState } from '../../shared/trackers/shelfContracts.ts';
import { parseShelfState } from '../../shared/trackers/shelfContracts.ts';

type IsUnchecked<Value> = 0 extends (1 & Value) ? true : false;
type Checked<Value extends false> = Value;

export type EntryIsChecked = Checked<IsUnchecked<ShelfEntry>>;

/**
 * Примеры запускает только компилятор. Полка меняется необратимыми PUT и DELETE, и
 * непроверенный снимок не имеет права доехать до состояния раздела молча.
 */
function checkContracts(input: unknown): void {
  // @ts-expect-error Непроверенный JSON не является снимком полки.
  const unchecked: ShelfState = input;
  // @ts-expect-error Ревизия снимка хранится числом, а не строкой интерфейса.
  const revision: ShelfState['revision'] = '1';

  const state = parseShelfState(input);

  // @ts-expect-error Полка может быть пустой.
  state.entries[0].title.toLowerCase();

  void [unchecked, revision];
}

void checkContracts;
