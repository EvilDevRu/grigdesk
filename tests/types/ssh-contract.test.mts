import type { SshAuditEntry, SshFile, SshSession } from '../../shared/plugins/ssh/sshContracts.ts';
import { parseSshHostKeyCheck, parseSshSessions } from '../../shared/plugins/ssh/sshContracts.ts';

type IsUnchecked<Value> = 0 extends (1 & Value) ? true : false;
type Checked<Value extends false> = Value;

export type SessionIsChecked = Checked<IsUnchecked<SshSession>>;
export type FileIsChecked = Checked<IsUnchecked<SshFile>>;
export type AuditIsChecked = Checked<IsUnchecked<SshAuditEntry>>;

/**
 * Примеры запускает только компилятор. Ключ хоста и доступ агента — рубежи доверия:
 * по ним человек отдаёт пароль root и открывает агенту чужую машину, и непроверенный
 * JSON не имеет права стать здесь ни статусом, ни разрешением.
 */
function checkContracts(input: unknown): void {
  // @ts-expect-error Непроверенный JSON не является списком сессий.
  const unchecked: SshSession[] = input;
  // @ts-expect-error Состояние ключа хоста закрыто перечислением.
  const status: ReturnType<typeof parseSshHostKeyCheck>['status'] = 'может быть';
  // @ts-expect-error Каталог и файл — объявленные значения, а не свободная строка.
  const kind: SshFile['type'] = 'symlink';

  const sessions = parseSshSessions(input);

  // @ts-expect-error Список сессий может быть пустым.
  sessions[0].label.toUpperCase();

  void [unchecked, status, kind];
}

void checkContracts;
