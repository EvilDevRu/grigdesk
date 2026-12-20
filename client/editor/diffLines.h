#pragma once

#include <QObject>
#include <QTextDocument>
#include <QVariantMap>
#include <memory>

class DiffLines : public QObject {
    Q_OBJECT
    Q_PROPERTY(QString family READ family CONSTANT)

public:
    using QObject::QObject;

    QString family() const;
    Q_INVOKABLE QVariantMap setup(const QString &source, const QString &path, bool light);
    Q_INVOKABLE QVariantMap line(int number, int opposite, DiffLines *other) const;

private:
    QStringView raw(int number) const;
    QString styled(int number, QStringView text) const;

    QString data;
    QList<int> offsets;
    std::unique_ptr<QTextDocument> document;
};
