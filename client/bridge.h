#pragma once

#include <QFutureWatcher>
#include <QQmlApplicationEngine>
#include <QTemporaryDir>
#include <QUrl>
#include <QVariantMap>
#include <memory>

#ifndef Q_OS_ANDROID
#include <QProcess>
#include <QTimer>

class Microphone final : public QObject {
    Q_OBJECT

public:
    explicit Microphone(QObject *parent);
    ~Microphone() override;
    Q_INVOKABLE void start();
    Q_INVOKABLE void stop(bool discard);

signals:
    void captured(const QString &pcm, bool cancelled);

private:
    QProcess recorder;
    QTimer limit;
    bool cancelled = false;
};
#endif

class PageReader final : public QObject {
    Q_OBJECT

public:
    explicit PageReader(int port, QObject *parent);
    ~PageReader() override;
    Q_INVOKABLE void fetch(const QVariantMap &query);
    Q_INVOKABLE bool login(const QVariantMap &query, const QString &password);
    Q_INVOKABLE void reset();
    Q_INVOKABLE void usePort(int number);
    Q_INVOKABLE bool openWebLink(const QString &source);
    Q_INVOKABLE bool fetchFilm(const QString &project, const QString &artifact,
                               const QString &kind, const QUrl &destination);
    Q_INVOKABLE bool playFilm();
    Q_INVOKABLE void previewPairing();
    Q_INVOKABLE void copy(const QString &source);
    Q_INVOKABLE QString projectIconFilter() const;
    Q_INVOKABLE QString projectIcon(const QUrl &file);
    Q_INVOKABLE QString markdown(const QString &source, int size);

signals:
    void received(const QVariantMap &page);

private:
    QFutureWatcher<QVariantMap> job;
    std::shared_ptr<QTemporaryDir> preview;
    QVariantMap pending;
    quint64 request = 0;
    int port;
    bool running = false;
    bool obsolete = false;
};

int deviceVault(const char *input, char *output, int capacity);

void loadClient(QQmlApplicationEngine &engine, int port, const QString &language,
                bool forceLanguage = false, bool demo = false);
