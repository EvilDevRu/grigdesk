#include "diffLines.h"
#include "highlight.h"

#include <QFontDatabase>
#include <QTextBlock>
#include <QTextLayout>

namespace {

/**
 * В StyledText попадают только собственные теги и цвет из палитры.
 * Любая разметка внутри исходника остаётся буквальным текстом.
 */
QString escape(QStringView value) {
    return value.toString().toHtmlEscaped()
        .replace(' ', "&nbsp;")
        .replace('\t', "&nbsp;&nbsp;&nbsp;&nbsp;");
}

int columns(QStringView text) {
    return text.size() + 3 * text.count('\t');
}
}

QString DiffLines::family() const {
    return QFontDatabase::systemFont(QFontDatabase::FixedFont).family();
}

/**
 * Для любой версии храним смещения строк. Общий разбор синтаксиса
 * ограничен по объёму, числу блоков и самой длинной строке обеих сторон.
 */
QVariantMap DiffLines::setup(const QString &source, const QString &path, bool light) {
    data = source;
    document.reset();
    offsets.clear();
    int widest = 0;
    int start = 0;

    while (start < data.size()) {
        offsets.append(start);
        const int end = data.indexOf('\n', start);
        const int next = end < 0 ? data.size() : end + 1;
        const int length = (end < 0 ? next : end) - start;
        widest = qMax(widest, columns(QStringView(data).sliced(start, length)));
        start = next;
    }

    if (!data.isEmpty() && data.size() <= 240000 && offsets.size() <= 6000 && widest <= 4000) {
        auto doc = std::make_unique<QTextDocument>();
        doc->setUndoRedoEnabled(false);
        doc->setPlainText(data);
        QString language;

        if (auto *syntax = highlightSource(doc.get(), path, light, language)) {
            syntax->rehighlight();
            document = std::move(doc);
        }
    }

    const bool noEnd = !data.isEmpty() && !data.endsWith('\n');
    return {{"count", offsets.size()}, {"longest", widest}, {"noEnd", noEnd}};
}

/**
 * Обрезаем только служебные символы конца строки. Пустая строка
 * внутри файла имеет номер, пустая сторона изменения номера не имеет.
 */
QStringView DiffLines::raw(int number) const {
    if (number < 1 || number > offsets.size()) {
        return {};
    }
    const int start = offsets[number - 1];
    int end = number < offsets.size() ? offsets[number] : data.size();

    if (end > start && data.at(end - 1) == '\n') {
        --end;
        if (end > start && data.at(end - 1) == '\r') {
            --end;
        }
    }

    return QStringView(data).sliced(start, end - start);
}

/**
 * Делегат запрашивает разметку только видимых строк. Отдельные документы
 * до и после сохраняют правильный контекст многострочных строк и комментариев.
 */
QString DiffLines::styled(int number, QStringView text) const {
    if (!document || text.isEmpty()) {
        return escape(text);
    }
    const auto block = document->findBlockByNumber(number - 1);
    if (!block.isValid() || block.text() != text) {
        return escape(text);
    }

    QString result;
    int offset = 0;
    const auto formats = block.layout()->formats();

    for (const auto &range : formats) {
        const auto brush = range.format.foreground();
        const int stop = range.start + range.length;
        if (range.start < offset || stop > text.size() || brush.style() == Qt::NoBrush) {
            continue;
        }

        result += escape(text.sliced(offset, range.start - offset));
        result += "<font color=\"" + brush.color().name() + "\">";
        result += escape(text.sliced(range.start, range.length));
        result += "</font>";
        offset = stop;
    }

    return result + escape(text.sliced(offset));
}

/**
 * Общие начало и конец парных строк не требуют выделения. При вставке
 * одного символа на противоположной стороне остаётся узкая метка позиции.
 */
QVariantMap DiffLines::line(int number, int opposite, DiffLines *other) const {
    const auto value = raw(number);
    const bool noEnd = number == offsets.size() && !data.isEmpty() && !data.endsWith('\n');
    QVariantMap result{{"text", styled(number, value)}, {"noEnd", noEnd}};
    if (!other || !opposite || !number) {
        return result;
    }

    const auto peer = other->raw(opposite);
    int prefix = 0;
    int suffix = 0;
    const auto limit = qMin(value.size(), peer.size());
    while (prefix < limit && value.at(prefix) == peer.at(prefix)) {
        ++prefix;
    }
    while (suffix < limit - prefix && value.at(value.size() - suffix - 1)
           == peer.at(peer.size() - suffix - 1)) {
        ++suffix;
    }

    result.insert("start", columns(value.first(prefix)));
    result.insert("length", columns(value.sliced(prefix, value.size() - prefix - suffix)));
    return result;
}
