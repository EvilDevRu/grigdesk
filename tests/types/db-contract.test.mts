import type { DbProfile, DbQuery, DbSession } from '../../shared/plugins/db/dbContracts.ts';
import { parseDbQueries, parseDbSessions } from '../../shared/plugins/db/dbContracts.ts';

type IsUnchecked<Value> = 0 extends (1 & Value) ? true : false;
type Checked<Value extends false> = Value;

export type ProfileIsChecked = Checked<IsUnchecked<DbProfile>>;
export type SessionIsChecked = Checked<IsUnchecked<DbSession>>;

/**
 * Примеры запускает только компилятор. Роль подключения и состояние запроса — рубежи
 * решений: по первой видно, что вообще разрешено, по второму — идёт запрос ещё или
 * уже снят. Непроверенный JSON не имеет права стать ни тем, ни другим.
 */
function checkContracts(input: unknown): void {
  // @ts-expect-error Непроверенный JSON не является списком сессий.
  const unchecked: DbSession[] = input;
  // @ts-expect-error Роль подключения закрыта перечислением.
  const role: DbProfile['role'] = 'админ';
  // @ts-expect-error Состояние запроса закрыто перечислением.
  const state: DbQuery['state'] = 'думает';

  const sessions = parseDbSessions(input);
  const queries = parseDbQueries(input);

  // @ts-expect-error Список сессий может быть пустым.
  sessions[0].label.trim();
  // @ts-expect-error Результата у идущего запроса ещё нет.
  queries[0]?.result.rows.length;

  void [unchecked, role, state];
}

void checkContracts;
