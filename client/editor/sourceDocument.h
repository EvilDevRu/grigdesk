#pragma once

#include <QPointer>
#include <QQuickTextDocument>
#include <QSyntaxHighlighter>
#include <QTextBlock>

class SourceDocument : public QObject {
    Q_OBJECT
    Q_PROPERTY(QString language READ language NOTIFY configured)
    Q_PROPERTY(int revision READ revision NOTIFY updated)
    Q_PROPERTY(int lineCount READ lineCount NOTIFY updated)
    Q_PROPERTY(bool modified READ modified NOTIFY updated)
    Q_PROPERTY(bool folded READ folded NOTIFY updated)
    Q_PROPERTY(QString family READ family CONSTANT)

public:
    using QObject::QObject;

    QString family() const;
    QString language() const { return syntax; }
    int revision() const { return generation; }
    int lineCount() const { return doc ? doc->blockCount() : 1; }
    bool modified() const { return doc && doc->isModified(); }
    bool folded() const { return !folds.isEmpty(); }

    Q_INVOKABLE void attach(QQuickTextDocument *document, const QString &path, bool light);
    Q_INVOKABLE void accept();
    Q_INVOKABLE void load(const QString &text);
    Q_INVOKABLE QString source() const;
    Q_INVOKABLE int offset(int line, int column = 1) const;
    Q_INVOKABLE int lineAt(int pos) const;
    Q_INVOKABLE int columnAt(int pos) const;
    Q_INVOKABLE QString lineText(int line) const;
    Q_INVOKABLE QVariantList visibleRows(int from, int count) const;
    Q_INVOKABLE void fold(int line);
    Q_INVOKABLE void unfold();
    Q_INVOKABLE QVariantMap find(const QString &term, bool exact, bool regex, int start, bool reverse);
    Q_INVOKABLE int replaceAll(const QString &term, const QString &value, bool exact, bool regex);
    Q_INVOKABLE QVariantList edit(const QVariantList &ranges, const QString &value, int erase = 0);
    Q_INVOKABLE QStringList suggestions(const QString &prefix) const;

signals:
    void updated();
    void configured();

private:
    void changed();
    void relayout();
    QPointer<QTextDocument> doc;
    QPointer<QSyntaxHighlighter> highlight;
    QString syntax;
    int generation = 0;
    QList<QTextBlock> folds;
    bool formatting = false;
};
