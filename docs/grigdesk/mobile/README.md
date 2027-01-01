# Приложение на телефоне

Для Android собирается общая с Linux программа Qt Quick с ядром Go. Телефон
подключается к API компьютера по TLS напрямую или через ретранслятор.
Пробная сборка с сервером на устройстве изолирована от обычной.

Читай перед правкой `client/`, `client/android/`, `utilities/relay/`, `server/src/lib/mobile/`,
`server/src/modules/mobile/` и `tools/mobile`.

## Контракты продукта

- [Qt Android — два APK из dev, ключи подписи, эмулятор, RuStore, GitHub и Google Play](qt-android-release.md)

- [Платформа мастера удалённого доступа и сохранение привязки](remote-access-platform.md)
- [Общий Qt Quick, узкая раскладка и проверка на устройстве](current-ui-parity.md)
- [Карточка машины, QR из меню Qt, ввод строки привязки и восстановление связи](machine-connections-design.md)
- [Два языка в Qt и виджете](interface-language.md)
- [Приложение Qt и системные службы Android](client-app.md)
- [Разрешение на оповещения и системные каналы](notifications.md)
- [Работа в фоне и ограничения обычной сборки](background-link.md)
- [Виджет «Конвейер»: счётчики главного экрана, обновление и состояния](pipeline-widget.md)
- [Микрофон в чате Qt, отмена и расшифровка длинной диктовки по частям](microphone-permissions.md)
- [Переход с прежнего пакета и обновление Qt](app-rename-transition.md)

## Устройство

- [Системный DNS телефона и ретранслятора с жёстким сроком](../server/isolated-statistics-fetch.md#нативные-ответы-и-потоки)

- [История. Восстановление интерфейса и чатов после фона: интервалы, плашка, «Подключиться сейчас» и живость SSE по heartbeat](../ui-history/connection-recovery.md)
- [Ретрансляторы в меню машины и проверка состояния](pairing-settings.md)
- [Развёртывание посредника, границы доступа, плановый перенос и замена при утечке ключа](relay-deploy.md)
- [Go-посредник одним файлом, ручной выбор порта, выпуск отдельно от Harness и TLS-пробы](relay-binary.md)
- [Сборка Qt APK, комплекты SDK и обе архитектуры](android-build.md)
- [Жесты, меню и оформление Qt для Android](../overview/qt-client.md)
- [Пробный пакет с Qt, локальной службой, справкой и установкой речи](android-runtime.md)
- [Упаковка Linux в APK: rootfs, PRoot и target SDK в DroidDeck](android-linux-packaging.md)
- [Gradle Wrapper из Qt и проверка контрольных сумм](gradle-wrapper.md)
- [Проверка release-варианта без создания ключа](release-check.md)

## Проверки

- [Запуск Android x86_64 по ярлыку из APK, ручная приёмка и посредник](checks.md)

## Прежнее приложение

- [История. Управляемая блокировка: фон, cold start, нативный экран и переход ключей по QR](app-lock.md)
- [История. Замеры веб-интерфейса и времени обработки в Android](client-performance.md)
- [История. Отказы relay только для своего пути, общий probe и сроки проверки связи](phone-route-recovery.md)
- [История. Один QR, профиль, выбор direct/relay и обновление маршрута прежним ключом](phone-access.md)
- [История. Авторизации Keystore закреплены при создании ключа и не меняются настройкой интерфейса](keystore-authorization.md)
- [История. Полный снимок подключения после разблокировки и совместимость с прежним ответом ok](unlock-shell-snapshot.md)
- [История. Разблокировка: повтор, поворот системного диалога и карточка входа](unlock-recovery.md)
- [История. Чаты в APK, проверка совместимости с сервером и загрузка истории порциями](packaged-chat-history.md)
- [История. Завершение привязки не отменяет выбранный человеком раздел](pairing-navigation.md)
