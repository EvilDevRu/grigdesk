#pragma once

#include <QFutureWatcher>
#include <QSize>
#include <memory>

class TerminalLink final : public QObject {
    Q_OBJECT

public:
    TerminalLink(int port, const QString &id);
    ~TerminalLink() override;
    void read();
    bool input(QByteArray data);
    bool resize(QSize size);

signals:
    void connected();
    void sessionsChanged();
    void output(const QByteArray &data);
    void disconnected();

private:
    struct Handle;
    std::shared_ptr<Handle> handle;
    struct Result {
        int status = -1;
        QByteArray bytes;
    };
    QFutureWatcher<Result> job;
};
