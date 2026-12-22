#include "../bridge.h"

#include <QDesktopServices>
#include <QFontMetricsF>
#include <QGuiApplication>
#include <QRegularExpression>
#include <QTextBlock>
#include <QTextCursor>
#include <QTextList>
#include <QTextTable>

namespace {

constexpr int maxColumns = 32;
constexpr int maxParts = 128;
constexpr int autoImages = 4;

class OfflineDocument final : public QTextDocument {
    QVariant loadResource(int, const QUrl &) override {
        return {};
    }
};

struct Style {
    int size;
    int space;
    int leading;
    QString link;
    QString code;
};

/**
 * Одинаковое правило действует при отрисовке и при клике. В частности,
 * разметка не даёт ссылке права открыть локальный файл или свою схему.
 */
bool webAddress(const QString &source) {
    const QUrl url(source, QUrl::StrictMode);
    return source.size() <= 8192 && url.isValid() && !url.host().isEmpty() && url.userInfo().isEmpty()
        && (url.scheme() == "https" || url.scheme() == "http");
}

/**
 * Qt сливает соседние ограждения с одним языком и теряет часть после пробела.
 * Даём верхним блокам разные метки до разбора. Не правим строки внутри кода.
 */
QString prepare(QString source, QHash<QString, QString> &languages) {
    static const QRegularExpression fence(R"(^ {0,3}(\x60{3,}|~{3,})(.*)$)");
    static const QRegularExpression divider(R"(^[ |:\t-]+$)");
    auto lines = source.replace("\r\n", "\n").replace('\r', '\n').split('\n');
    if (lines.size() > 4097) {
        return {};
    }
    QString open;
    for (QString &line : lines) {
        const auto match = fence.match(line);
        if (!open.isEmpty()) {
            if (match.captured(1).startsWith(open) && match.captured(2).trimmed().isEmpty()) {
                open.clear();
            }
            continue;
        }

        // Qt дополняет короткие строки таблицы до ширины заголовка.
        // Ограничиваем разделитель ещё до создания всех пустых ячеек.
        if (line.count('|') > maxColumns + 1 && line.contains('-') && divider.match(line).hasMatch()) {
            return {};
        }
        const bool valid = match.captured(1).startsWith('~') || !match.captured(2).contains(QChar(0x60));
        if (match.hasMatch() && valid) {
            open = match.captured(1);
            const auto key = QString("grigdesk-code-%1").arg(languages.size());
            languages.insert(key, match.captured(2).trimmed());
            line = line.left(match.capturedEnd(1)) + key;
        } else if (!line.isEmpty() && !line.startsWith("    ") && !line.startsWith('\t')
                   && !line.endsWith('\\') && !line.endsWith("  ")) {
            line += "  ";
        }
    }

    return lines.join('\n');
}

/**
 * Строим только текстовые фрагменты разрешённых видов. Цвет стандартной ссылки
 * QTextDocument не учитывает тёмную тему. Пользовательские стили и HTML не копируем.
 */
QString inlineText(const QTextBlock &block, const Style &style, bool header = false) {
    QString out;
    for (auto it = block.begin(); !it.atEnd(); ++it) {
        const auto fragment = it.fragment();
        const auto format = fragment.charFormat();
        auto text = fragment.text().toHtmlEscaped();
        if (format.isImageFormat()) {
            const auto alt = format.stringProperty(QTextFormat::ImageAltText);
            text = alt.isEmpty() ? "[…]" : alt.toHtmlEscaped();
        }
        const auto families = format.property(QTextFormat::FontFamilies).toStringList();
        if (format.fontFixedPitch() || families.contains("monospace")) {
            text = "<span style=\"font-family:monospace;background-color:" + style.code
                + "\">" + text + "</span>";
        }
        if (format.fontWeight() >= QFont::DemiBold && !header) {
            text = "<b>" + text + "</b>";
        }
        if (format.fontItalic()) {
            text = "<i>" + text + "</i>";
        }
        if (format.fontStrikeOut()) {
            text = "<s>" + text + "</s>";
        }
        if (format.isAnchor() && webAddress(format.anchorHref())) {
            text = "<a href=\"" + format.anchorHref().toHtmlEscaped() + "\"><span style=\"color:"
                + style.link + ";text-decoration:underline\">" + text + "</span></a>";
        }
        out += text;
    }

    return out;
}

/**
 * Вложенность, нумерация с произвольного числа и флажок принадлежат блоку Qt.
 * У маркера свой отступ, чтобы перенос длинной строки выравнивался по тексту.
 */
QString listMarker(const QTextBlock &block) {
    using Marker = QTextBlockFormat::MarkerType;
    if (block.blockFormat().marker() == Marker::Checked) {
        return "☑";
    }
    if (block.blockFormat().marker() == Marker::Unchecked) {
        return "☐";
    }
    const auto list = block.textList();
    if (list->format().style() >= QTextListFormat::ListSquare) {
        return "•";
    }
    return list->itemText(block).toHtmlEscaped();
}

/**
 * Соседние абзацы остаются одним выделяемым документом. Заголовки подчиняются
 * выбранному размеру шрифта, интервалы зависят от плотности интерфейса.
 */
QString paragraph(const QTextBlock &block, const Style &style, bool first) {
    int level = block.blockFormat().headingLevel();
    if (!level && first && !block.textList() && !block.begin().atEnd() && block.length() < 121) {
        const auto fragment = block.begin().fragment();
        if (fragment.length() == block.length() - 1 && fragment.charFormat().fontWeight() >= QFont::Bold) {
            level = 2;
        }
    }
    int gap = block.textList() ? style.space / 2 : style.space;
    QString text = inlineText(block, style);
    QString css;
    if (level) {
        const auto size = style.size + qMax(1, 7 - level * 2);
        css = QString("font-size:%1px;font-weight:700;").arg(size);
        gap += style.space;
    }
    if (const auto list = block.textList()) {
        const int indent = qBound(1, list->format().indent(), 5);
        const int offset = style.size * (indent + 1);
        css += QString("margin-left:%1px;text-indent:-%2px;").arg(offset).arg(style.size + 5);
        text = listMarker(block) + "&nbsp;&nbsp;" + text;
    }

    css += QString("line-height:%1%;margin-top:%2px;margin-bottom:0px;")
        .arg(style.leading).arg(first ? 0 : gap);
    return "<p style=\"" + css + "\">" + text + "</p>";
}

/**
 * Из таблицы берём структуру и форматирование ячеек. Естественная ширина нужна
 * только для пропорций колонок. Доступное место рассчитывает сам компонент QML.
 */
QVariantMap tableBlock(QTextTable *table, const Style &style) {
    QFont font;
    font.setPixelSize(style.size);
    QFontMetricsF metrics(font);
    QList<int> widths(table->columns(), 0);
    QVariantList rows;
    for (int i = 0; i < table->rows(); ++i) {
        QVariantList cells;
        for (int j = 0; j < table->columns(); ++j) {
            const auto cell = table->cellAt(i, j);
            QStringList parts;
            int align = Qt::AlignLeft;
            for (auto it = cell.begin(); !it.atEnd(); ++it) {
                const auto block = it.currentBlock();
                parts.append(inlineText(block, style, i == 0));
                align = block.blockFormat().alignment() & Qt::AlignHorizontal_Mask;
                const int width = qCeil(metrics.horizontalAdvance(block.text().left(64)));
                widths[j] = qMax(widths.at(j), width);
            }
            cells.append(QVariantMap{
                {"html", parts.join("<br>")},
                {"alignment", align}
            });
        }
        rows.append(QVariant(cells));
    }

    return {
        {"kind", "table"},
        {"rows", rows},
        {"widths", QVariant::fromValue(widths)}
    };
}

/**
 * Для отдельной картинки отдаём подпись и ссылку только компоненту просмотра.
 * Сам документ никогда не загружает ресурс, включая file и внешние адреса.
 */
QVariantMap imageBlock(const QTextBlock &block) {
    if (block.length() != 2 || block.begin().atEnd()) {
        return {};
    }
    const auto format = block.begin().fragment().charFormat();
    if (!format.isImageFormat()) {
        return {};
    }
    return {
        {"kind", "image"},
        {"alt", format.stringProperty(QTextFormat::ImageAltText)},
        {"path", format.toImageFormat().name()}
    };
}

/**
 * Идём по верхнему уровню документа, без повторного обхода ячеек. У блоков кода
 * отдельный исходник для копирования. Цитата отделена от соседних обычных абзацев.
 */
QVariantList blocks(QTextFrame *root, const Style &style, const QHash<QString, QString> &languages) {
    QVariantList result;
    int pictures = 0;
    QString previous;
    QString tone;
    QString content;
    auto flush = [&]() {
        if (previous.isEmpty()) {
            return;
        }
        if (previous.startsWith("code:")) {
            const auto key = previous.mid(5);
            result.append(QVariantMap{
                {"kind", "code"},
                {"language", languages.value(key, key)},
                {"source", content}
            });
        } else {
            result.append(QVariantMap{
                {"kind", previous},
                {"tone", tone},
                {"html", content}
            });
        }
        previous.clear();
        tone.clear();
        content.clear();
    };

    for (auto it = root->begin(); !it.atEnd(); ++it) {
        if (result.size() > maxParts) {
            return {};
        }
        if (auto table = qobject_cast<QTextTable *>(it.currentFrame())) {
            if (table->columns() > maxColumns) {
                return {};
            }
            flush();
            result.append(tableBlock(table, style));
            continue;
        }

        const auto block = it.currentBlock();
        const auto format = block.blockFormat();
        if (format.hasProperty(QTextFormat::BlockCodeLanguage)) {
            const auto key = "code:" + format.stringProperty(QTextFormat::BlockCodeLanguage);
            if (previous != key) {
                flush();
                previous = key;
            } else {
                content += '\n';
            }
            content += block.text();
            continue;
        }
        if (format.hasProperty(QTextFormat::BlockTrailingHorizontalRulerWidth)) {
            flush();
            result.append(QVariantMap{{"kind", "rule"}});
        }
        if (block.text().isEmpty()) {
            continue;
        }
        auto image = imageBlock(block);
        if (!image.isEmpty()) {
            ++pictures;
            image.insert("deferred", pictures > autoImages);
            flush();
            result.append(image);
            continue;
        }

        const bool quoted = format.intProperty(QTextFormat::BlockQuoteLevel) > 0;
        const QString kind = quoted ? "quote" : "text";
        if (quoted) {
            static const QRegularExpression callout(R"(^\[!(note|tip|important|warning|caution)\]$)");
            const auto marker = callout.match(block.text().toLower());
            if (marker.hasMatch()) {
                flush();
                previous = kind;
                tone = marker.captured(1);
                tone[0] = tone.front().toUpper();
                continue;
            }
        }
        if (kind != previous) {
            flush();
            previous = kind;
        }
        content += paragraph(block, style, content.isEmpty());
    }
    flush();
    return result.size() <= maxParts ? result : QVariantList{};
}

}

/**
 * Разбираем весь ответ за один проход, сохраняя ссылки по сноскам. Для слишком
 * большого документа оставляем доступным исходник без построения тысяч делегатов.
 */
QVariantList PageReader::markdown(const QString &source, const QVariantMap &options) {
    if (source.size() > 256 * 1024) {
        return {};
    }

    const Style style{
        options.value("size").toInt(),
        options.value("space").toInt(),
        options.value("leading").toInt(),
        options.value("link").value<QColor>().name(),
        options.value("code").value<QColor>().name()
    };
    QHash<QString, QString> languages;
    OfflineDocument document;
    const QTextDocument::MarkdownFeatures github(QTextDocument::MarkdownDialectGitHub);
    const auto prepared = prepare(source, languages);
    if (prepared.isEmpty()) {
        return {};
    }
    document.setMarkdown(prepared, github | QTextDocument::MarkdownNoHTML);
    if (document.blockCount() > 4096) {
        return {};
    }
    return blocks(document.rootFrame(), style, languages);
}

/**
 * Документы конвейера используют HTML в одном выделяемом поле. Сохраняем
 * их форматирование и заменяем изображения подписями перед выводом.
 */
QString PageReader::markdown(const QString &source, int size) {
    OfflineDocument document;
    auto font = QGuiApplication::font();
    font.setPixelSize(size);
    document.setDefaultFont(font);
    const QTextDocument::MarkdownFeatures github(QTextDocument::MarkdownDialectGitHub);
    document.setMarkdown(source, github | QTextDocument::MarkdownNoHTML);

    QList<QTextFragment> images;
    for (auto block = document.begin(); block.isValid(); block = block.next()) {
        if (block.textList()) {
            QTextBlockFormat listStyle;
            listStyle.setTopMargin(size * 0.4);
            listStyle.setBottomMargin(size * 0.2);
            QTextCursor(block).mergeBlockFormat(listStyle);
        }
        for (auto it = block.begin(); !it.atEnd(); ++it) {
            if (it.fragment().charFormat().isImageFormat()) {
                images.prepend(it.fragment());
            }
        }
    }

    for (const auto &image : images) {
        const auto alt = image.charFormat().stringProperty(QTextFormat::ImageAltText);
        QTextCursor cursor(&document);
        cursor.setPosition(image.position());
        cursor.setPosition(image.position() + image.length(), QTextCursor::KeepAnchor);
        cursor.insertText(alt.isEmpty() ? QStringLiteral("[…]") : alt, QTextCharFormat());
    }

    return document.toHtml();
}

/**
 * Передаём URL внешнему браузеру только после явного действия человека.
 * Даже допустимая ссылка в демонстрационном режиме остаётся неактивной.
 */
bool PageReader::openWebLink(const QString &source) {
    return port && webAddress(source) && QDesktopServices::openUrl(QUrl(source, QUrl::StrictMode));
}
