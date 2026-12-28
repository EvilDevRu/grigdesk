#include "sourceDocument.h"
#include "highlight.h"

#include <QFontDatabase>
#include <QRegularExpression>
#include <QScopedValueRollback>
#include <QTextCursor>

QString SourceDocument::family() const {
    return QFontDatabase::systemFont(QFontDatabase::FixedFont).family();
}

void SourceDocument::changed() {
    ++generation;
    emit updated();
}

/**
 * Qt Quick владеет документом, адаптер отвечает только за его инструменты.
 * При смене темы заменяется подсветка без сброса курсора, стека отмены и признака записи.
 */
void SourceDocument::attach(QQuickTextDocument *document, const QString &path, bool light) {
    auto *next = document ? document->textDocument() : nullptr;
    if (!next) {
        return;
    }
    if (doc != next) {
        if (doc) {
            disconnect(doc, nullptr, this, nullptr);
        }
        doc = next;
        connect(doc, &QTextDocument::modificationChanged, this, &SourceDocument::changed);
        connect(doc, &QTextDocument::contentsChange, this, [this](int, int removed, int added) {
            if (!formatting && (removed || added)) {
                if (folded()) {
                    unfold();
                }
                changed();
            }
        });
    }

    QScopedValueRollback<bool> guard(formatting, true);
    delete highlight.data();
    highlight = highlightSource(doc, path, light, syntax);
    if (highlight) {
        highlight->rehighlight();
    }
    emit configured();
    changed();
}

/**
 * Отметка сохранения принадлежит стеку Undo документа. Возврат к этой
 * точке автоматически снимает признак изменения вкладки.
 */
void SourceDocument::accept() {
    if (doc) {
        doc->setModified(false);
        changed();
    }
}

/**
 * Новые абзацы наследуют интервал первого. Вставка одним блоком избавляет
 * Qt от повторной раскладки всего текста, история Undo начинается с первой правки.
 */
void SourceDocument::load(const QString &text) {
    if (!doc) {
        return;
    }

    QScopedValueRollback<bool> guard(formatting, true);
    doc->setUndoRedoEnabled(false);
    QTextCursor cursor(doc);
    cursor.beginEditBlock();
    cursor.select(QTextCursor::Document);
    cursor.removeSelectedText();

    QTextBlockFormat format;
    format.setLineHeight(136, QTextBlockFormat::ProportionalHeight);
    cursor.setBlockFormat(format);
    cursor.insertText(text);
    cursor.endEditBlock();

    doc->setUndoRedoEnabled(true);
    accept();
}

/**
 * Обычный toPlainText заменяет неразрывные пробелы, что портит исходник.
 * Восстанавливаем только границы блоков документа, внешние EOL хранит вкладка.
 */
QString SourceDocument::source() const {
    return doc ? doc->toRawText().replace(QChar::ParagraphSeparator, '\n') : QString();
}

int SourceDocument::lineAt(int pos) const {
    return doc ? doc->findBlock(qBound(0, pos, doc->characterCount() - 1)).blockNumber() + 1 : 1;
}

/**
 * Позиция после удаления текста может на один сигнал отстать от документа.
 * Сначала ограничиваем её новым концом, затем считаем столбец от единицы.
 */
int SourceDocument::columnAt(int pos) const {
    if (!doc) {
        return 1;
    }
    pos = qBound(0, pos, doc->characterCount() - 1);
    return pos - doc->findBlock(pos).position() + 1;
}

/**
 * Переход по устаревшей координате ограничивается последней строкой
 * и концом её текста. Блоки в документе нумеруются с нуля.
 */
int SourceDocument::offset(int line, int column) const {
    if (!doc) {
        return 0;
    }
    const auto block = doc->findBlockByNumber(qBound(1, line, doc->blockCount()) - 1);
    return block.position() + qBound(0, column - 1, block.length() - 1);
}

QString SourceDocument::lineText(int line) const {
    return doc ? doc->findBlockByNumber(line - 1).text() : QString();
}

namespace {

/**
 * Вложенность определяется длиной начальных пробелов и табуляций.
 * Текст внутри строки, включая скобки в литералах, на глубину не влияет.
 */
int indentation(const QString &text) {
    int pos = 0;
    while (pos < text.length() && text.at(pos).isSpace()) {
        ++pos;
    }
    return pos;
}

bool header(const QTextBlock &block) {
    const auto after = block.next();
    return after.isValid() && !block.text().trimmed().isEmpty()
        && indentation(after.text()) > indentation(block.text());
}
}

/**
 * Выдаём только видимые строки поля номеров. Вычисление координат позиций
 * остаётся в TextEdit, поэтому масштабирование и другой шрифт не сдвигают метки.
 */
QVariantList SourceDocument::visibleRows(int from, int count) const {
    QVariantList list;
    if (!doc) {
        return list;
    }
    auto block = doc->findBlock(qBound(0, from, doc->characterCount() - 1));
    while (block.isValid() && list.size() < count) {
        if (block.isVisible()) {
            list.append(QVariantMap{
                {"line", block.blockNumber() + 1},
                {"pos", block.position()},
                {"foldable", header(block)},
                {"folded", folds.contains(block)}
            });
        }
        block = block.next();
    }
    return list;
}

/**
 * Сворачиваем отступы без удаления текста и без изменения Undo.
 * Перед любой правкой раскрываем скрытые блоки, включая вложенные.
 */
void SourceDocument::fold(int line) {
    if (!doc) {
        return;
    }
    auto block = doc->findBlockByNumber(line - 1);
    if (!block.isValid() || !header(block)) {
        return;
    }
    if (folds.contains(block)) {
        unfold();
        return;
    }
    const int depth = indentation(block.text());
    QScopedValueRollback<bool> guard(formatting, true);
    folds.append(block);
    for (auto next = block.next(); next.isValid(); next = next.next()) {
        if (!next.text().trimmed().isEmpty() && indentation(next.text()) <= depth) {
            break;
        }
        next.setVisible(false);
        next.setLineCount(0);
        next.clearLayout();
    }
    relayout();
    changed();
}

/**
 * Восстанавливаем все блоки до вычисления координат перехода по ссылке.
 * Карта строк пересчитывается штатной раскладкой QTextDocument.
 */
void SourceDocument::unfold() {
    if (!doc || folds.isEmpty()) {
        return;
    }
    QScopedValueRollback<bool> guard(formatting, true);
    folds.clear();
    for (auto block = doc->begin(); block.isValid(); block = block.next()) {
        if (!block.isVisible()) {
            block.setVisible(true);
            block.setLineCount(1);
        }
    }
    relayout();
    changed();
}

/**
 * Переразметка видимости не меняет байты. Qt Quick хранит собственные
 * узлы строк и высоту, поэтому сообщаем об обновлении формата всего диапазона.
 */
void SourceDocument::relayout() {
    const int count = doc->characterCount();
    doc->markContentsDirty(0, count);
    emit doc->contentsChange(0, count, count);
    emit doc->contentsChanged();
}

namespace {

/**
 * Обычный поиск экранирует пользовательский текст целиком. В режиме
 * регулярных выражений ограничиваем объём работы одного совпадения.
 */
QRegularExpression pattern(const QString &term, bool exact, bool regex) {
    const auto source = regex ? QStringLiteral("(*LIMIT_MATCH=100000)") + term
                              : QRegularExpression::escape(term);
    return QRegularExpression(source, exact ? QRegularExpression::NoPatternOption
                                            : QRegularExpression::CaseInsensitiveOption);
}
}

/**
 * Следующее совпадение ищется с переносом через конец файла.
 * Интервалы в UTF-16 совпадают с координатами Qt Quick и языкового сервера.
 */
QVariantMap SourceDocument::find(const QString &term, bool exact, bool regex, int start, bool reverse) {
    const auto re = pattern(term, exact, regex);
    if (!doc || term.isEmpty() || !re.isValid()) {
        return {{"invalid", !re.isValid()}};
    }

    const auto data = source();
    auto matches = re.globalMatch(data);
    QRegularExpressionMatch chosen;
    QRegularExpressionMatch wrap;
    while (matches.hasNext()) {
        const auto candidate = matches.next();
        if (!candidate.capturedLength()) {
            continue;
        }
        if (!wrap.hasMatch() || reverse) {
            wrap = candidate;
        }
        if (reverse ? candidate.capturedEnd() <= start : candidate.capturedStart() >= start) {
            chosen = candidate;
            if (!reverse) {
                break;
            }
        }
    }
    if (!chosen.hasMatch()) {
        chosen = wrap;
    }
    if (!chosen.hasMatch()) {
        return {};
    }
    unfold();
    return {{"start", chosen.capturedStart()}, {"end", chosen.capturedEnd()}};
}

/**
 * Массовая замена ограничивает размер будущего документа и фиксируется
 * одной операцией отмены. Нулевые совпадения не создают бесконечный ввод.
 */
int SourceDocument::replaceAll(const QString &term, const QString &value, bool exact, bool regex) {
    const auto re = pattern(term, exact, regex);
    if (!doc || term.isEmpty() || !re.isValid()) {
        return -1;
    }
    const auto data = source();
    auto matches = re.globalMatch(data);
    QString result;
    int next = 0;
    int count = 0;
    while (matches.hasNext()) {
        const auto hit = matches.next();
        if (!hit.capturedLength()) {
            continue;
        }
        result += QStringView(data).mid(next, hit.capturedStart() - next);
        result += value;
        next = hit.capturedEnd();
        if (result.size() > 1500000) {
            return -1;
        }
        ++count;
    }

    if (count) {
        result += QStringView(data).mid(next);
        if (result.toUtf8().size() > 1500000) {
            return -1;
        }
        unfold();
        QTextCursor cursor(doc);
        cursor.select(QTextCursor::Document);
        cursor.insertText(result);
    }
    return count;
}

/**
 * Параллельные курсоры применяются справа налево за одну правку.
 * Пересекающиеся диапазоны отклоняются до первого изменения документа.
 */
QVariantList SourceDocument::edit(const QVariantList &ranges, const QString &value, int erase) {
    if (!doc || ranges.isEmpty() || ranges.size() > 256 || ranges.size() * value.size() > 1500000) {
        return {};
    }
    QList<QPair<int, int>> sorted;
    for (const auto &range : ranges) {
        const auto fields = range.toMap();
        const int start = fields.value("start", -1).toInt();
        const int end = fields.value("end", -1).toInt();
        if (start < 0 || start > end || end >= doc->characterCount()) {
            return {};
        }
        if (erase && start == end) {
            // Составной символ может занимать несколько позиций UTF-16.
            // Доверяем выбор его границы механизму навигации самого редактора.
            QTextCursor cursor(doc);
            cursor.setPosition(start);
            const auto direction = erase < 0 ? QTextCursor::PreviousCharacter : QTextCursor::NextCharacter;
            cursor.movePosition(direction, QTextCursor::KeepAnchor);
            sorted.emplaceBack(cursor.selectionStart(), cursor.selectionEnd());
        } else {
            sorted.emplaceBack(start, end);
        }
    }
    std::sort(sorted.begin(), sorted.end());
    int last = -1;
    int delta = 0;
    QVariantList positions;
    for (const auto &[start, end] : std::as_const(sorted)) {
        if (start < last) {
            return {};
        }
        last = end;
        const int pos = start + delta + value.size();
        if (positions.isEmpty() || positions.constLast().toMap().value("end") != pos) {
            positions.append(QVariantMap{{"start", pos}, {"end", pos}});
        }
        delta += value.size() - (end - start);
    }

    unfold();
    QTextCursor cursor(doc);
    cursor.beginEditBlock();
    for (auto pair = sorted.crbegin(); pair != sorted.crend(); ++pair) {
        cursor.setPosition(pair->first);
        cursor.setPosition(pair->second, QTextCursor::KeepAnchor);
        cursor.insertText(value);
    }
    cursor.endEditBlock();
    return positions;
}

/**
 * Без фонового сервиса предлагаем локальные имена из текущего текста.
 * Список ограничен и никогда не читает другие файлы самостоятельно.
 */
QStringList SourceDocument::suggestions(const QString &prefix) const {
    if (!doc || prefix.isEmpty()) {
        return {};
    }
    static const QRegularExpression words(QStringLiteral("[a-zA-Z_][a-zA-Z0-9_]*"));
    QStringList items;
    const auto data = source();
    auto matches = words.globalMatch(data);
    while (items.size() < 40 && matches.hasNext()) {
        const auto word = matches.next().captured();
        if (word.size() > prefix.size() && word.startsWith(prefix, Qt::CaseInsensitive)
                && !items.contains(word)) {
            items.append(word);
        }
    }
    items.sort();
    return items;
}
