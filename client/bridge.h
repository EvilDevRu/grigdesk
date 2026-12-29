#pragma once

#include <QFutureWatcher>
#include <QQmlApplicationEngine>
#include <QQuickTextDocument>
#include <QSet>
#include <QTemporaryDir>
#include <QUrl>
#include <QVariantMap>
#include <atomic>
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
    enum NotificationEvent { Answer, Decision, TestNotification, ChatRequest };
    Q_ENUM(NotificationEvent)

    explicit PageReader(int port, QObject *parent);
    ~PageReader() override;

    Q_INVOKABLE PageReader *independent(QObject *owner);
    Q_INVOKABLE void fetch(const QVariantMap &query);
    Q_INVOKABLE bool login(const QVariantMap &query, const QString &password);
    Q_INVOKABLE bool loginRelayKey(const QVariantMap &query, const QUrl &file, const QString &passphrase);
    Q_INVOKABLE void reset();
    Q_INVOKABLE void usePort(int number);
    Q_INVOKABLE bool openWebLink(const QString &source);
    Q_INVOKABLE bool fetchFilm(const QString &project, const QString &artifact,
                               const QString &kind, const QUrl &destination);
    Q_INVOKABLE bool playFilm();
    Q_INVOKABLE bool fetchChatMedia(const QString &chatId, const QString &name, const QUrl &destination);
    Q_INVOKABLE bool fetchChatResult(const QString &chatId, const QString &path,
                                     const QString &name, const QUrl &destination);
    Q_INVOKABLE bool playChatMedia();
    Q_INVOKABLE void previewPairing();
#ifdef Q_OS_ANDROID
    Q_INVOKABLE void scanPairing(const QString &prompt);
#endif
    Q_INVOKABLE void notify(NotificationEvent event, const QString &language, bool sound);
    Q_INVOKABLE void requestNotifications();
    Q_INVOKABLE void copy(const QString &source);
    Q_INVOKABLE bool pasteImage(QObject *owner);
    Q_INVOKABLE void releasePastedImage(const QUrl &file);
    Q_INVOKABLE void removeDraftText(const QString &name);
    Q_INVOKABLE qint64 monotonicMs() const;
    Q_INVOKABLE QString projectIconFilter() const;
    Q_INVOKABLE QString projectIcon(const QUrl &file);
    Q_INVOKABLE QString markdown(const QString &source, int size);
    Q_INVOKABLE QVariantList markdown(const QString &source, const QVariantMap &style);
    Q_INVOKABLE QString markedCaption(const QString &source, const QString &needle, const QColor &ink);
    Q_INVOKABLE void highlightMatches(QQuickTextDocument *item, const QString &needle,
                                      const QColor &background, const QColor &foreground);
    Q_INVOKABLE QString highlightCode(QQuickTextDocument *item, const QString &language, bool light);
    Q_INVOKABLE QUrl chatImage(QObject *owner, const QString &chat, const QString &source) const;

signals:
    void received(const QVariantMap &page);
    void invalidated();
    void imagePasted(QObject *owner, const QUrl &file, const QString &error);
    void notificationTested(bool accepted);

private:
    void previewText(const QString &text);
    enum class Media { Film, ChatMedia, ChatResult };
    struct ChatPreview {
        QString chat;
        QString name;
        QString path;
    };

    bool fetchMedia(Media media, const QString &owner, const QString &file,
                    const QString &kind, const QUrl &destination);
    void postNotification(const QString &message, bool sound, bool test);
    bool submitSecret(const QVariantMap &query, const QString &password, const QUrl &file);
    QFutureWatcher<QVariantMap> job;
    std::shared_ptr<QTemporaryDir> preview;
    // У черновиков разных машин общий временный каталог. Удалять по запросу
    // можно только файлы, которые этот читатель создал сам.
    std::shared_ptr<QTemporaryDir> pasted;
    QSet<QString> pastedFiles;
    quint64 pasteIndex = 0;
    ChatPreview chatPreview;
    std::shared_ptr<std::atomic_bool> mediaCancelled;
    QVariantMap pending;
    quint64 request = 0;
    int port;
    bool running = false;
    bool obsolete = false;
};

int deviceVault(const char *input, char *output, int capacity);
const QVariantMap &clientCatalogs();

void loadClient(QQmlApplicationEngine &engine, int port, const QString &language,
                bool forceLanguage = false, bool demo = false, const QString &profile = {});
