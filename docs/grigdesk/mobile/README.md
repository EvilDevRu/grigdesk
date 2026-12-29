# Приложение на телефоне

В `mobile/` Android-приложение использует общий интерфейс в WebView и локальную трубу.
Отдельный клиент в `client/` использует Go и Qt Quick. У него свои сборки и публикация.
Привязанные машины доступны через отдельный клиентский TLS-вход напрямую или через
посредника. Основной HTTP слушает loopback.

Читай перед правкой: `mobile/`, `utilities/relay/`, `server/src/lib/mobile/`,
`server/src/modules/mobile/`, `tools/mobile`, `tools/qtAndroid`.

## Контракты продукта

- [Qt Android — RuStore, GitHub Releases, Google Play и подпись пакетов](qt-android-release.md)

- [Платформа мастера удалённого доступа и сохранение привязки](remote-access-platform.md)
- [Прогресс установки и отключение ретранслятора в Qt](../overview/qt-client.md#удалённый-доступ-через-vps)
- [Актуальный общий интерфейс: Android-пакет, полный охват экранов и пределы сверки](current-ui-parity.md)
- [Машины: текущая карточка, нижнее меню, QR и восстановление связи](machine-connections-design.md)
- [Язык установки :client, общие каталоги и сообщения оболочки](interface-language.md)
- [Полное приложение Android: WebView, локальная труба и нативные действия](client-app.md)
- [Системные оповещения: нативный канал трубы, разрешение и тап по оповещению](notifications.md)
- [Работа в фоне: связь клиента и работа встроенного сервера при свёрнутом окне](background-link.md)
- [Виджет «Конвейер»: счётчики главного экрана, обновление и состояния](pipeline-widget.md)
- [Разрешения микрофона WebView и проверка их наличия в готовом APK](microphone-permissions.md)
- [Переход на GrigDesk: пакет 0.1.0, подпись и новая привязка](app-rename-transition.md)

## Устройство

- [Системный DNS телефона и ретранслятора с жёстким сроком](../server/isolated-statistics-fetch.md#нативные-ответы-и-потоки)

- [Управляемая блокировка: фон, cold start, нативный экран и переход ключей по QR](app-lock.md)
- [Общие замеры UI и optional время внутри трубы](client-performance.md)
- [Восстановление интерфейса и чатов после фона: интервалы, плашка, «Подключиться сейчас» и живость SSE по heartbeat](../web/connection-recovery.md)
- [Отказы relay только для своего пути, общий probe и сроки проверки связи](phone-route-recovery.md)
- [Один QR, профиль, выбор direct/relay и обновление маршрута прежним ключом](phone-access.md)
- [Авторизации Keystore закреплены при создании ключа и не меняются настройкой интерфейса](keystore-authorization.md)
- [Полный снимок подключения после разблокировки и совместимость с прежним ответом ok](unlock-shell-snapshot.md)
- [Разблокировка: повтор, поворот системного диалога и карточка входа](unlock-recovery.md)
- [Ретрансляторы в настройках: добавление, env, состояние связи и удаление](pairing-settings.md)
- [Развёртывание посредника, границы доступа, плановый перенос и замена при утечке ключа](relay-deploy.md)
- [Системный маршрут к ретранслятору и продолжение старой установки](relay-deploy.md#маршрут-к-ретранслятору)
- [Go-посредник одним файлом, местная сборка для мастера VPS, ручной выбор порта и TLS-пробы](relay-binary.md)
- [Сборка Android, инструменты в папке данных, debug APK в dists и ключ подписи](android-build.md)
- [Запуск клиента на Qt и «Стриж» в цветах темы Android](../overview/qt-client.md#запуск-и-выбор-машины)
  и [имя GrigDesk, слои значка со «Стрижом» и уведомления](../overview/qt-client.md#окно)
- [Жесты, нижнее меню и оформление GrigDesk Qt](../overview/qt-client.md#навигация)
- [Пробный APK: заставка при запуске и возврате из фона, каталог Harness и установка речи](android-runtime.md)
- [Упаковка Linux в APK: rootfs, PRoot и target SDK в DroidDeck](android-linux-packaging.md)
- [Gradle Wrapper в git: зачем хранится, сверка jar и архива Gradle](gradle-wrapper.md)
- [Проверка release-варианта без создания ключа](release-check.md)
- [Чаты в APK: совместимость Git-ворктри, порции истории, realtime и диагностика](packaged-chat-history.md)
- [Завершение привязки не отменяет выбранный человеком раздел](pairing-navigation.md)

## Проверки

- [Автоматические проверки Android и посредника, браузерная проверка настроек](checks.md)
