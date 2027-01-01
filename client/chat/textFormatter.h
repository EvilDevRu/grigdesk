#pragma once

#include <QColor>
#include <QQuickTextDocument>
#include <QVariantMap>

// Сервис Markdown выбирает представление и передаёт параметры темы.
// Форматирование не зависит от подключения, загрузку и переходы выполняет экран.
class TextFormatter : public QObject {
    Q_OBJECT

public:
    static constexpr int maxPreviewUnits = 1024;

    Q_INVOKABLE QVariantList messageBlocks(const QString &source, const QVariantMap &style) const;
    Q_INVOKABLE QString preview(const QString &source, int limit = maxPreviewUnits) const;
    Q_INVOKABLE QString documentHtml(const QString &source, int size, const QColor &link,
                                     qreal leading, const QVariantMap &style = {}) const;

    Q_INVOKABLE QString markedCaption(const QString &source, const QString &needle, const QColor &ink) const;
    Q_INVOKABLE void highlightMatches(QQuickTextDocument *item, const QString &needle,
                                      const QColor &background, const QColor &foreground) const;
    Q_INVOKABLE QString highlightCode(QQuickTextDocument *item, const QString &language, bool light) const;
};
