#pragma once

#include <QJsonObject>
#include <QObject>
#include <QPointer>
#include <QTimer>
#include <QVariantList>

#ifndef Q_OS_ANDROID
#include <QProcess>
#endif

class LanguageClient : public QObject {
    Q_OBJECT
    Q_PROPERTY(QString name READ name NOTIFY stateChanged)
    Q_PROPERTY(bool ready READ ready NOTIFY stateChanged)
    Q_PROPERTY(QString path READ path NOTIFY stateChanged)
    Q_PROPERTY(QVariantList problems READ problems NOTIFY diagnostics)

public:
    explicit LanguageClient(QObject *parent = nullptr);
    ~LanguageClient() override;

    QString name() const { return program; }
    QString path() const { return document; }
    bool ready() const { return initialized; }
    QVariantList problems() const { return issues; }

    Q_INVOKABLE QVariantMap inspect(const QString &root, const QString &path) const;
    Q_INVOKABLE void start(const QString &root, const QString &path, const QString &executable);
    Q_INVOKABLE void stop();
    Q_INVOKABLE void sync(const QString &path, const QString &text);
    Q_INVOKABLE void saved();
    Q_INVOKABLE void query(const QString &action, int line, int column);

signals:
    void stateChanged();
    void diagnostics();
    void failure();
    void suggestions(const QStringList &items);
    void locations(const QString &action, const QVariantList &items);

private:
    struct Request {
        QString action;
        int version;
    };

    void receive();
    void dispatch(const QJsonObject &message);
    void respond(const QJsonObject &message);
    void announce();
    void publish(const QJsonObject &params);
    void transmit(const QJsonObject &message);
    void notify(const QString &method, const QJsonObject &params);
    void request(const QString &method, const QJsonObject &params, const QString &action);
    void disconnectDocument();
    void abort();
    QJsonObject folder() const;
    QString relativePath(const QString &url) const;

    QString program;
    QString root;
    QString document;
    QString text;
    QString uri;
    QString language;
    int version = 0;
    int serial = 0;
    bool initialized = false;
    bool stopping = false;
    bool incremental = false;
    bool saveNotification = false;
    bool saveText = false;
    QByteArray incoming;
    QMap<int, Request> requests;
    QVariantList issues;
    QTimer timeout;
#ifndef Q_OS_ANDROID
    QPointer<QProcess> process;
#endif
};
