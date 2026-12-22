#include "../bridge.h"
#include "../editor/highlight.h"

#include <QRegularExpression>
#include <QTextDocument>

/**
 * Подключаем тот же подсветчик, что и в редакторе. Из языка выводим только
 * расширение фиктивного имени, сам блок остаётся обычным выделяемым текстом.
 */
QString PageReader::highlightCode(QQuickTextDocument *item, const QString &language, bool light) {
    if (!item || !item->textDocument()) {
        return language;
    }
    auto document = item->textDocument();
    static const QString key = QStringLiteral("chatSyntax");
    delete document->findChild<QSyntaxHighlighter *>(key, Qt::FindDirectChildrenOnly);

    static const QRegularExpression token("^[a-z0-9+#-]{1,32}$");
    if (document->characterCount() > 20001 || !token.match(language.toLower()).hasMatch()) {
        return language;
    }

    static const QHash<QString, QString> aliases{
        {"javascript", "js"},
        {"typescript", "ts"},
        {"python", "py"},
        {"rust", "rs"},
        {"ruby", "rb"},
        {"golang", "go"},
        {"kotlin", "kt"},
        {"shell", "sh"},
        {"zsh", "sh"},
        {"c++", "cpp"},
        {"c#", "cs"},
        {"csharp", "cs"}
    };
    const auto tag = language.toLower();
    const auto path = "chat." + aliases.value(tag, tag);
    QString name;
    if (auto highlight = highlightSource(document, path, light, name)) {
        highlight->setObjectName(key);
        highlight->rehighlight();
    }

    return name.isEmpty() ? language : name;
}
