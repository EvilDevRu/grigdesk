package local.grigdesk.client.pipe;

import java.io.InputStream;
import java.net.Socket;
import java.util.concurrent.ExecutorService;

public interface PipeTransport extends AutoCloseable {
  PipeResponse forward(HttpHead head, InputStream body) throws Exception;
  void upgrade(HttpHead head, Socket downstream, InputStream input, ExecutorService pool) throws Exception;
  void probe() throws Exception;
  void close();

  /**
   * Свободные соединения пула считаются недоверенными: после фона или смены сети сервер мог
   * закрыть их без FIN, и запрос по такому соединению висел бы до срока заголовков.
   * Реализация без пула ничего не делает.
   */
  default void evict() {
  }
}
