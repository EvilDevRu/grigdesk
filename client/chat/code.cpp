#include "textFormatter.h"
#include "../editor/highlight.h"

#include <QRegularExpression>
#include <QTextBlock>
#include <QTextCursor>
#include <QTextDocument>
#include <QTextLayout>

/**
 * Подключаем тот же подсветчик, что и в редакторе. Из языка выводим только
 * расширение фиктивного имени, сам блок остаётся обычным выделяемым текстом.
 */
QString TextFormatter::highlightCode(QQuickTextDocument *item, const QString &language, bool light) const {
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

/**
 * Ищем в видимом тексте, чтобы разметка ссылок и форматирование Markdown
 * не попадали в диапазон. Сохраняем раскраску кода и выделение пользователя.
 */
void TextFormatter::highlightMatches(QQuickTextDocument *item, const QString &needle,
                                     const QColor &background, const QColor &foreground) const {
    auto *document = item ? item->textDocument() : nullptr;
    if (!document) {
        return;
    }
    constexpr int searchMark = QTextFormat::UserProperty + 1;
    QTextCharFormat mark;
    mark.setProperty(searchMark, true);
    mark.setBackground(background);
    mark.setForeground(foreground);

    // Объединяем обновления, чтобы TextEdit перерисовал и уже видимые строки.
    QTextCursor cursor(document);
    cursor.beginEditBlock();
    for (auto block = document->begin(); block.isValid(); block = block.next()) {
        auto *layout = block.layout();
        auto formats = layout->formats();
        formats.removeIf([](const QTextLayout::FormatRange &range) {
            return range.format.boolProperty(searchMark);
        });
        if (!needle.isEmpty()) {
            const auto text = block.text();
            qsizetype start = 0;
            while ((start = text.indexOf(needle, start, Qt::CaseInsensitive)) >= 0) {
                formats.append({int(start), int(needle.size()), mark});
                start += needle.size();
            }
        }
        if (formats != layout->formats()) {
            layout->setFormats(formats);
            document->markContentsDirty(block.position(), block.length());
        }
    }
    cursor.endEditBlock();
}

/**
 * Однострочная подпись списка поддерживает сокращение с многоточием.
 * Экранируем и обычный текст, и совпадения перед передачей в StyledText.
 */
QString TextFormatter::markedCaption(const QString &source, const QString &needle, const QColor &ink) const {
    if (needle.isEmpty()) {
        return {};
    }

    QString result;
    qsizetype start = 0;
    qsizetype pos = 0;
    while ((pos = source.indexOf(needle, start, Qt::CaseInsensitive)) >= 0) {
        result += source.mid(start, pos - start).toHtmlEscaped();
        result += "<font color=\"" + ink.name() + "\"><b>";
        result += source.mid(pos, needle.size()).toHtmlEscaped();
        result += "</b></font>";
        start = pos + needle.size();
    }
    if (!result.isEmpty()) {
        result += source.mid(start).toHtmlEscaped();
    }
    return result;
}
