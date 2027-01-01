#pragma once

#include <QFileInfo>
#include <QUrl>

/**
 * Системный диалог отдаёт локальный абсолютный путь или URI Android.
 * Не разрешаем адрес с чужим сетевым узлом, запросом или фрагментом.
 */
inline QString selectedFilePath(const QUrl &url) {
    if (!url.isValid() || url.hasFragment()) {
        return {};
    }
#ifdef Q_OS_ANDROID
    if (url.scheme() == "content" && !url.host().isEmpty()) {
        return url.toString(QUrl::FullyEncoded);
    }
#endif
    if (!url.isLocalFile() || !url.authority().isEmpty() || url.hasQuery()) {
        return {};
    }
    const auto path = url.toLocalFile();
    return QFileInfo(path).isAbsolute() ? path : QString();
}
