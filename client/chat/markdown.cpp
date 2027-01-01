#include "textFormatter.h"
#include "../bridge.h"
#include "libgrigdesk_core.h"

#include <QDesktopServices>
#include <QFontMetricsF>
#include <QGuiApplication>
#include <QJsonDocument>
#include <QJsonObject>
#include <QRegularExpression>
#include <QTextBlock>
#include <QTextCursor>
#include <QTextList>
#include <QTextTable>
#include <QUuid>

namespace {

constexpr int maxColumns = 32;
constexpr int maxParts = 128;
constexpr int autoImages = 4;

struct Style {
    int size;
    int space;
    int leading;
    QString link;
    QString code;
};

struct Markers {
    QHash<QString, QString> languages;
    QHash<QString, QString> visualizations;
};

/**
 * Вставка занимает отдельную строку ответа. Разбираем JSON до Markdown,
 * чтобы пробелы, скобки и подчёркивания в пути сохранились буквально.
 */
QString visualization(const QString &line) {
    static const QString prefix = QStringLiteral("\uE200visualize\uE202");
    const auto text = line.trimmed();
    if (!text.startsWith(prefix) || !text.endsWith(QChar(0xE201)) || text.size() > 32768) {
        return {};
    }

    const auto json = text.mid(prefix.size(), text.size() - prefix.size() - 1);
    const auto object = QJsonDocument::fromJson(json.toUtf8()).object();
    const auto path = object.value("path").toString();
    static const QRegularExpression unsafe(R"([\\\p{Cc}\p{Cf}]|//|/(?:\.{1,2}|\.git|\.state)/)");
    if (!path.startsWith('/') || path.size() > 4096 || unsafe.match(path).hasMatch()) {
        return {};
    }
    if (!path.endsWith(".html", Qt::CaseInsensitive) && !path.endsWith(".htm", Qt::CaseInsensitive)) {
        return {};
    }
    return path;
}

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
 * Внутреннюю ссылку создаём только из проверенного пути. Схема от автора
 * сообщения не пройдёт повторно как адрес записи.
 */
QString mediaPath(const QString &source) {
    if (source.isEmpty() || source.size() > 8192 || source.contains(QChar::Null)) {
        return {};
    }
    char *raw = GrigdeskChatMediaPath(source.toUtf8().data());
    const auto name = QString::fromUtf8(raw);
    free(raw);
    return name;
}

/**
 * Слова в подписи управляют только выбором между плеером и диалогом.
 * У прочих медиассылок обе команды доступны на панели прослушивания.
 */
QString chatLink(const QString &source, const QString &label) {
    static const QRegularExpression guide(R"(^#/help/[a-z][a-z0-9-]*(#[^\s#]*)?$)");
    if (webAddress(source) || guide.match(source).hasMatch()) {
        return source;
    }
    const auto name = mediaPath(source);
    if (name.isEmpty()) {
        return {};
    }
    static const QRegularExpression save(
        QStringLiteral(R"(^[^\p{L}\p{N}]*(скачать|сохранить|download|save)(?![\p{L}\p{N}]))"),
        QRegularExpression::CaseInsensitiveOption);
    const bool download = save.match(label).hasMatch();

    // В ответах о коде .ts и .mts обычно обозначают TypeScript. Ссылку на MPEG-TS
    // включаем только при явной подписи просмотра или скачивания.
    static const QRegularExpression video(
        QStringLiteral(R"(\b((по)?смотреть|видео|воспроизвести|watch|video|play|mpeg[ -]?ts)(?=$|[\s:]))"),
        QRegularExpression::CaseInsensitiveOption | QRegularExpression::UseUnicodePropertiesOption);
    const bool ambiguous = name.endsWith(".ts", Qt::CaseInsensitive)
        || name.endsWith(".mts", Qt::CaseInsensitive);
    if (ambiguous && !download && !video.match(label).hasMatch()) {
        return {};
    }

    const auto action = download ? "save:" : "play:";
    return QStringLiteral("grigdesk-media:") + action + QUrl::toPercentEncoding(name);
}

/**
 * Ссылка на подготовленный файл остаётся кликабельной, но не открывает путь
 * средствами ОС. Разбор и проверка расширения принадлежат Go-модулю чата.
 */
QString resultLink(const QString &source, const QString &label) {
    if (source.isEmpty() || source.size() > 8192 || source.contains(QChar::Null)) {
        return {};
    }
    char *raw = GrigdeskChatResultPath(source.toUtf8().data(), label.toUtf8().data());
    const auto name = QString::fromUtf8(raw);
    free(raw);
    if (name.isEmpty()) {
        return {};
    }
    return QStringLiteral("grigdesk-result:") + QString::fromLatin1(QUrl::toPercentEncoding(name));
}

/**
 * Qt сливает соседние ограждения с одним языком и теряет часть после пробела.
 * Даём верхним блокам разные метки до разбора. Не правим строки внутри кода.
 */
QString prepare(QString source, Markers &markers) {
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
            const auto key = QString("grigdesk-code-%1").arg(markers.languages.size());
            markers.languages.insert(key, match.captured(2).trimmed());
            line = line.left(match.capturedEnd(1)) + key;
            continue;
        }
        if (line.isEmpty() || line.startsWith("    ") || line.startsWith('\t')) {
            continue;
        }
        if (line.contains(QChar(0xE200))) {
            const auto path = visualization(line);
            if (!path.isEmpty()) {
                if (markers.visualizations.size() >= maxParts) {
                    return {};
                }
                const auto key = QUuid::createUuid().toString(QUuid::Id128);
                markers.visualizations.insert(key, path);
                line = "\n" + key + "\n";
                continue;
            }
        }
        if (!line.endsWith('\\') && !line.endsWith("  ")) {
            line += "  ";
        }
    }

    return lines.join('\n');
}

// Все представления используют один диалект без HTML и загрузки ресурсов.
// Сообщения и их превью дополнительно сохраняют границы кода и метки макетов.
class OfflineDocument final : public QTextDocument {
public:
    Markers markers;

    void parse(const QString &source) {
        const MarkdownFeatures github(MarkdownDialectGitHub);
        setMarkdown(source, github | MarkdownNoHTML);
    }

    // Ограничиваем число блоков и до разбора, и по структуре готового документа.
    // При отказе каждый режим сам выбирает вид исходного текста.
    bool parseMessage(const QString &source) {
        if (source.size() > 256 * 1024) {
            return false;
        }

        const auto prepared = prepare(source, markers);
        if (prepared.isEmpty()) {
            return false;
        }

        parse(prepared);
        return blockCount() <= 4096;
    }

private:
    QVariant loadResource(int, const QUrl &) override {
        return {};
    }
};

QString imageCaption(const QTextCharFormat &format) {
    const auto alt = format.stringProperty(QTextFormat::ImageAltText);
    return alt.isEmpty() ? QStringLiteral("[…]") : alt;
}

/**
 * Строим только текстовые фрагменты разрешённых видов. Цвет стандартной ссылки
 * QTextDocument не учитывает тёмную тему. Пользовательские стили и HTML не копируем.
 */
QString inlineText(const QTextBlock &block, const Style &style, bool header = false) {
    QString out;
    QString target;
    QString label;
    QString content;
    auto flush = [&]() {
        auto href = chatLink(target, label);
        if (href.isEmpty()) {
            href = resultLink(target, label);
        }
        if (!href.isEmpty()) {
            out += "<a href=\"" + href.toHtmlEscaped() + "\"><span style=\"color:"
                + style.link + ";text-decoration:underline\">" + content + "</span></a>";
        } else {
            out += content;
        }
        content.clear();
        label.clear();
    };

    for (auto it = block.begin(); !it.atEnd(); ++it) {
        const auto fragment = it.fragment();
        const auto format = fragment.charFormat();
        auto source = format.isAnchor() ? format.anchorHref() : QString();
        auto plain = fragment.text();
        if (format.isImageFormat()) {
            plain = imageCaption(format);
            const auto image = format.toImageFormat().name();
            if (source.isEmpty() && !mediaPath(image).isEmpty()) {
                source = image;
            }
        }
        if (source != target) {
            flush();
            target = source;
        }

        auto text = plain.toHtmlEscaped();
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
        content += text;
        label += plain;
    }
    flush();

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

int headingSize(int base, int level) {
    return base + qMax(1, 7 - level * 2);
}

/**
 * Фон задаём всей таблице. Qt Quick закрашивает отдельные ячейки только
 * под текстом. Документ остаётся доступен для выделения вместе со ссылками.
 */
void formatTable(QTextTable *table, const QVariantMap &style) {
    auto format = table->format();

    // У таблицы Markdown первая строка служит шапкой. Импорт Qt даёт
    // ей полужирное начертание, но оставляет headerRowCount равным нулю.
    format.setHeaderRowCount(1);
    format.setWidth(QTextLength(QTextLength::PercentageLength, 100));
    format.setBorderCollapse(true);
    format.setBackground(style.value("surface").value<QColor>());
    format.setBorder(style.value("border").toInt());
    format.setBorderBrush(style.value("line").value<QColor>());
    format.setBorderStyle(QTextFrameFormat::BorderStyle_Solid);
    format.setCellSpacing(0);
    format.setCellPadding(style.value("padding").toInt());
    table->setFormat(format);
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
        const auto size = headingSize(style.size, level);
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
    if (!format.isImageFormat() || !mediaPath(format.toImageFormat().name()).isEmpty()) {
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
QVariantList blocks(QTextFrame *root, const Style &style, const Markers &markers) {
    QVariantList result;
    QString previous;
    QString tone;
    QString content;
    int pictures = 0;
    auto flush = [&]() {
        if (previous.isEmpty()) {
            return;
        }
        if (previous.startsWith("code:")) {
            const auto key = previous.mid(5);
            result.append(QVariantMap{
                {"kind", "code"},
                {"language", markers.languages.value(key, key)},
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
        const auto path = markers.visualizations.value(block.text());
        if (!path.isEmpty()) {
            flush();
            result.append(QVariantMap{
                {"kind", "visualization"},
                {"name", path.section('/', -1)},
                {"path", path}
            });
            continue;
        }
        auto image = imageBlock(block);
        if (!image.isEmpty()) {
            flush();
            image.insert("deferred", ++pictures > autoImages);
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
QVariantList TextFormatter::messageBlocks(const QString &source, const QVariantMap &options) const {
    OfflineDocument document;
    if (!document.parseMessage(source)) {
        return {};
    }

    const Style style{
        options.value("size").toInt(),
        options.value("space").toInt(),
        options.value("leading").toInt(),
        options.value("link").value<QColor>().name(),
        options.value("code").value<QColor>().name()
    };
    return blocks(document.rootFrame(), style, document.markers);
}

/**
 * В списке нужен только видимый текст. Ограничиваем и местный черновик,
 * а для обычной строки при наборе не создаём документ на каждый символ.
 */
QString TextFormatter::preview(const QString &source, int limit) const {
    auto text = source.left(qBound(0, limit, maxPreviewUnits));
    if (!text.isEmpty() && text.back().isHighSurrogate()) {
        text.chop(1);
    }

    static const QRegularExpression markup(R"([#*_`~\[<>&\\\n\r]|^\s*(?:[-+]|\d+[.)])\s)");
    if (!text.contains(markup) && !text.contains(QChar(0xE200))) {
        return text.simplified();
    }

    // Сервер может закончить фрагмент поиска посреди адреса ссылки.
    // Сохраняем полную подпись, не додумывая отсутствующую часть адреса.
    static const QRegularExpression clipped(R"(!?\[([^\[\]\n]+)\]\((?:<[^>\n]*>?|[^\s()`]*)\z)");
    text.replace(clipped, QStringLiteral("\\1"));

    OfflineDocument document;
    if (!document.parseMessage(text)) {
        return text.simplified();
    }

    QString result;
    for (auto block = document.begin(); block.isValid(); block = block.next()) {
        result += ' ';
        const auto path = document.markers.visualizations.value(block.text());
        if (!path.isEmpty()) {
            result += path.section('/', -1);
            continue;
        }
        for (auto it = block.begin(); !it.atEnd(); ++it) {
            const auto part = it.fragment();
            const auto format = part.charFormat();
            result += format.isImageFormat() ? imageCaption(format) : part.text();
        }
    }
    return result.simplified();
}

/**
 * Справка и конвейер используют HTML в одном выделяемом поле. Сохраняем
 * их форматирование и заменяем изображения подписями перед выводом.
 */
QString TextFormatter::documentHtml(const QString &source, int size, const QColor &link,
                                    qreal leading, const QVariantMap &style) const {
    OfflineDocument document;
    auto font = QGuiApplication::font();
    font.setPixelSize(size);
    document.setDefaultFont(font);
    document.parse(source);

    const auto code = style.value("code").value<QColor>();
    if (!style.isEmpty()) {
        for (auto *frame : document.rootFrame()->childFrames()) {
            if (auto *table = qobject_cast<QTextTable *>(frame)) {
                formatTable(table, style);
            }
        }
    }

    struct Span {
        int start;
        int end;
        int level;
        QTextCharFormat style;
    };
    QList<Span> styled;
    QList<QTextFragment> images;
    for (auto block = document.begin(); block.isValid(); block = block.next()) {
        const auto level = block.blockFormat().headingLevel();
        QTextBlockFormat spacing;
        if (link.isValid() || leading > 0 || block.textList()) {
            spacing.setTopMargin(level ? size : size * (block.textList() ? 0.4 : 0.45));
            spacing.setBottomMargin(size * (block.textList() ? 0.2 : 0.45));
        }
        if (leading > 0) {
            spacing.setLineHeight(leading * 100, QTextBlockFormat::ProportionalHeight);
            if (!block.position()) {
                spacing.setTopMargin(0);
            }
            if (level) {
                spacing.setHeadingLevel(0);
            }
        }
        QTextCursor(block).mergeBlockFormat(spacing);
        for (auto it = block.begin(); !it.atEnd(); ++it) {
            const auto part = it.fragment();
            auto paint = part.charFormat();
            if (paint.isImageFormat()) {
                images.prepend(part);
                continue;
            }
            const auto mono = code.isValid() && (paint.fontFixedPitch()
                || paint.property(QTextFormat::FontFamilies).toStringList().contains("monospace"));
            if (mono) {
                paint.setBackground(code);
            }
            if (mono || (leading > 0 && level) || (link.isValid() && paint.isAnchor())) {
                styled.append({
                    part.position(),
                    part.position() + part.length(),
                    leading > 0 ? level : 0,
                    paint
                });
            }
        }
    }

    // Стандартный синий цвет ссылок Qt почти неразличим на тёмной теме.
    // После смены формата Qt может слить соседние фрагменты. Их позиции
    // сохраняются до замены картинок, поэтому применяем стили по диапазонам.
    for (auto &[start, end, level, style] : styled) {
        QTextCursor cursor(&document);
        cursor.setPosition(start);
        cursor.setPosition(end, QTextCursor::KeepAnchor);
        if (link.isValid() && style.isAnchor()) {
            style.setForeground(link);
        }
        if (level) {
            // При экспорте Qt предпочитает xx-large явному размеру.
            // Снимаем его у фрагмента, сохраняя ссылки и выделение.
            style.clearProperty(QTextFormat::FontSizeAdjustment);
            style.setProperty(QTextFormat::FontPixelSize, headingSize(size, level));
            style.setFontWeight(QFont::Bold);
        }
        cursor.setCharFormat(style);
    }

    for (const auto &image : images) {
        QTextCursor cursor(&document);
        cursor.setPosition(image.position());
        cursor.setPosition(image.position() + image.length(), QTextCursor::KeepAnchor);
        cursor.insertText(imageCaption(image.charFormat()), QTextCharFormat());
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
