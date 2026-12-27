#include "../bridge.h"

#include <QCoreApplication>
#include <QJniObject>
#include <QPointer>
#include <QtCore/private/qandroidextras_p.h>

namespace {
constexpr int scanRequest = 0x4751;
constexpr int resultOk = -1;

bool permissionDenied(const QJniObject &data) {
    const auto key = QJniObject::fromString(QStringLiteral("MISSING_CAMERA_PERMISSION"));
    return data.isValid() && data.callMethod<jboolean>("getBooleanExtra",
        "(Ljava/lang/String;Z)Z", key.object(), jboolean(false));
}

QString scanText(const QJniObject &data) {
    const auto key = QJniObject::fromString(QStringLiteral("SCAN_RESULT"));
    return data.callObjectMethod("getStringExtra",
        "(Ljava/lang/String;)Ljava/lang/String;", key.object()).toString();
}
}

/**
 * Android возвращает результат в своём потоке. Разбор запускаем в очереди Qt
 * только для живой формы, код не проходит через QML или системный буфер обмена.
 */
void PageReader::scanPairing(const QString &prompt) {
    const auto context = QNativeInterface::QAndroidApplication::context();
    const auto hint = QJniObject::fromString(prompt);
    const auto intent = QJniObject::callStaticObjectMethod("local/grigdesk/qtpreview/PairScanner",
        "intent", "(Landroid/content/Context;Ljava/lang/String;)Landroid/content/Intent;",
        context.object(), hint.object());
    if (!intent.isValid()) {
        emit received({{"error", "pairCameraUnavailable"}});
        return;
    }

    QtAndroidPrivate::startActivity(intent, scanRequest,
        [reader = QPointer<PageReader>(this)](int, int result, const QJniObject &data) {
            QMetaObject::invokeMethod(qApp, [reader, result, data] {
                if (!reader) {
                    return;
                }
                if (result == resultOk && data.isValid()) {
                    reader->previewText(scanText(data));
                } else if (permissionDenied(data)) {
                    emit reader->received({{"error", "pairCameraDenied"}});
                } else {
                    emit reader->received({});
                }
            }, Qt::QueuedConnection);
        });
}
