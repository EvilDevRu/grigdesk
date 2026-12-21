#pragma once

#include <QVariantMap>

namespace Recordings {
QVariantMap inspect(const QVariantList &urls);
bool saveText(const QUrl &url, const QString &text);
QVariantMap upload(quint64 request, int port, const QVariantMap &query);
}
