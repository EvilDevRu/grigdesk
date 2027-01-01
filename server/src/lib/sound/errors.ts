// Наружу уходит только известный код отказа. В исключениях CLI и декодера
// могут быть локальные пути, служебные аргументы и текст реплики.
export class SoundError extends Error {
  readonly status: number;

  constructor(code: string, status = 400) {
    super(code);
    this.status = status;
  }
}
