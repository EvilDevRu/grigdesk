import type {
  ShowcaseJob,
  ShowcaseOverview,
  ShowcaseProject,
  ShowcaseTarget,
} from '../../shared/plugins/showcase/showcaseContracts.ts';

type IsUnchecked<Value> = 0 extends (1 & Value) ? true : false;
type Checked<Value extends false> = Value;

export type ProjectIsChecked = Checked<IsUnchecked<ShowcaseProject>>;

/**
 * Эти примеры выполняет только компилятор. Каждое ожидаемое нарушение обязано
 * остаться ошибкой: ослабление контракта сломает обязательный typecheck.
 */
function checkContracts(
  input: unknown,
  overview: ShowcaseOverview,
  job: ShowcaseJob,
  target: ShowcaseTarget,
): void {
  // @ts-expect-error Непроверенный JSON нельзя класть в состояние раздела.
  const unchecked: ShowcaseOverview = input;
  // @ts-expect-error Вид цели закрыт перечислением: показывать «что-нибудь» нельзя.
  const kind: NonNullable<ShowcaseProject['ref']>['kind'] = 'anything';
  // @ts-expect-error Среда показа объявляется профилем, а не выдумывается клиентом.
  const environment: ShowcaseOverview['projects'][number]['state'] = 'almost-ready';
  // @ts-expect-error Список роликов бывает пустым.
  overview.projects[0].title.toUpperCase();

  // Готовая цель несёт область показа, заблокированная — причину. Обе ветки
  // обязаны различаться компилятором, иначе «нет стенда» покажется как «готово».
  if (target.status === 'ready') {
    target.scope.targetLabel.toUpperCase();
    // @ts-expect-error У готовой цели нет причины отказа.
    target.reason.toUpperCase();
  } else {
    target.reason.toUpperCase();
    // @ts-expect-error У заблокированной цели нет области показа.
    target.scope.profile.toUpperCase();
  }

  if (job.state === 'running') {
    job.progress.label.toUpperCase();
    // @ts-expect-error Незавершённое задание не имеет времени завершения.
    job.finishedAt.toUpperCase();
  }

  const absentRef: ShowcaseProject['ref'] = null;

  void absentRef;
  void unchecked;
  void kind;
  void environment;
}

void checkContracts;
