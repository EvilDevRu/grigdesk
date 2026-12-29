#include "bridge.h"

/**
 * В системный канал передаём подпись только одного из известных событий.
 * Текст разговора и запросы на решение остаются внутри клиента.
 */
void PageReader::notify(NotificationEvent event, const QString &language, bool sound) {
    QString key;
    switch (event) {
    case Answer:
        key = QStringLiteral("prefNotifyAnswer");
        break;
    case Decision:
        key = QStringLiteral("prefNotifyDecision");
        break;
    case ChatRequest:
        key = QStringLiteral("prefNotifyRequest");
        break;
    case TestNotification:
        key = QStringLiteral("prefTestText");
        break;
    default:
        return;
    }

    const auto labels = clientCatalogs().value(language).toMap();
    postNotification(labels.value(key).toString(), sound, event == TestNotification);
}

#ifdef Q_OS_ANDROID
#include <QCoreApplication>
#include <QJniObject>

static constexpr auto widget = "local/grigdesk/qtpreview/PipelineWidget";

/**
 * При смене машины сразу убираем старые счётчики. Планировщик Android
 * обращается к серверу в фоне, если на рабочем столе есть хотя бы один виджет.
 */
void PageReader::syncWidget(const QString &language, bool reset) {
    auto context = QNativeInterface::QAndroidApplication::context();
    auto locale = QJniObject::fromString(language);
    QJniObject::callStaticMethod<void>(widget, "refresh",
        "(Landroid/content/Context;Ljava/lang/String;Z)V", context.object(), locale.object(), jboolean(reset));
}

bool PageReader::takePipelineRequest() {
    return QJniObject::callStaticMethod<jboolean>(widget, "takeRequest", "()Z");
}

static constexpr auto notifications = "local/grigdesk/qtpreview/Notifications";

void PageReader::requestNotifications() {
    auto context = QNativeInterface::QAndroidApplication::context();
    QJniObject::callStaticMethod<void>(notifications, "request",
        "(Landroid/content/Context;)V", context.object());
}

/**
 * Уведомления относятся только к отслеживаемым событиям работающего клиента.
 * Каналы звука создаёт Android, решение пользователя в системе имеет приоритет.
 */
void PageReader::postNotification(const QString &message, bool sound, bool test) {
    auto context = QNativeInterface::QAndroidApplication::context();
    auto text = QJniObject::fromString(message);
    const auto accepted = QJniObject::callStaticMethod<jboolean>(notifications, "show",
        "(Landroid/content/Context;Ljava/lang/String;Z)Z",
        context.object(), text.object(), jboolean(sound));
    if (test) {
        if (!accepted) {
            requestNotifications();
        }
        emit notificationTested(accepted);
    }
}
#elif defined(GRIGDESK_DESKTOP)
#include <QApplication>
#include <QSystemTrayIcon>

void PageReader::requestNotifications() {
}

/**
 * Используем системный значок работающего приложения. Если область уведомлений
 * недоступна, проба вернёт отказ и не покажет ложное подтверждение.
 */
void PageReader::postNotification(const QString &message, bool sound, bool test) {
    const bool ready = QSystemTrayIcon::isSystemTrayAvailable() && QSystemTrayIcon::supportsMessages();
    if (ready) {
        static auto *tray = new QSystemTrayIcon(QApplication::windowIcon(), qApp);
        tray->show();
        tray->showMessage(QStringLiteral(GRIGDESK_APP_NAME), message,
                          sound ? QSystemTrayIcon::Information : QSystemTrayIcon::NoIcon);
    }
    if (test) {
        emit notificationTested(ready);
    }
}
#else
#include <QDBusConnection>
#include <QDBusMessage>
#include <QDBusPendingCallWatcher>
#include <QDBusPendingReply>

void PageReader::requestNotifications() {
}

/**
 * Служба рабочего стола получает только заголовок и название события.
 * Успех пробы подтверждает ответ демона, без блокировки потока интерфейса.
 */
void PageReader::postNotification(const QString &message, bool sound, bool test) {
    auto call = QDBusMessage::createMethodCall("org.freedesktop.Notifications",
        "/org/freedesktop/Notifications", "org.freedesktop.Notifications", "Notify");
    QVariantMap hints{{"suppress-sound", !sound}};
    if (sound) {
        hints.insert("sound-name", "message-new-instant");
    }
    const auto name = QStringLiteral(GRIGDESK_APP_NAME);
    call << name << uint(0) << QString() << name
         << message.toHtmlEscaped() << QStringList() << hints << -1;
    auto pending = QDBusConnection::sessionBus().asyncCall(call, 5000);
    if (test) {
        auto *watcher = new QDBusPendingCallWatcher(pending, this);
        connect(watcher, &QDBusPendingCallWatcher::finished, this, [this, watcher]() {
            QDBusPendingReply<uint> reply = *watcher;
            emit notificationTested(!reply.isError());
            watcher->deleteLater();
        });
    }
}
#endif
