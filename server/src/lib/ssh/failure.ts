/**
 * Отказ раздела с машинным кодом. HTTP-слой переводит код в статус ответа, а панель
 * различает по нему «сессия потеряна» и «так нельзя»: текст сообщения человеку
 * читаемый, но решение принимается по коду, и потому он обязан быть у каждого отказа.
 */
export class SshFailure extends Error {
  code: string;
  timedOut = false;

  constructor(code: string, message: string) {
    super(message);
    this.name = 'SshFailure';
    this.code = code;
  }
}
