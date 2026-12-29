#pragma once

#include <QObject>
#include <QTimer>

#if defined(Q_OS_ANDROID) || defined(Q_OS_WIN) || defined(Q_OS_MACOS)
#include "speechPcm.h"

#include <QPointer>

class QAudioSource;
class QIODevice;
#else
#include <QProcess>
#endif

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
    QTimer limit;

#if defined(Q_OS_ANDROID) || defined(Q_OS_WIN) || defined(Q_OS_MACOS)
    void openInput();
    void readInput();
    void closeInput();
    void failed();

    QAudioSource *source = nullptr;
    QPointer<QIODevice> stream;
    SpeechPcm recording;
    quint64 generation = 0;
    bool active = false;
#else
    QProcess recorder;
    bool cancelled = false;
#endif
};
