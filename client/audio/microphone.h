#pragma once

#include "speechRecording.h"

#include <QObject>

#if defined(Q_OS_ANDROID) || defined(Q_OS_WIN) || defined(Q_OS_MACOS)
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
    Q_INVOKABLE void nextPart();
    Q_INVOKABLE void discardParts();

signals:
    void captured(const QString &pcm, bool cancelled, bool more);

private:
    void finish(bool discard);
    SpeechRecording audio;

#if defined(Q_OS_ANDROID) || defined(Q_OS_WIN) || defined(Q_OS_MACOS)
    void openInput();
    void readInput();
    void closeInput();
    void failed();

    QAudioSource *source = nullptr;
    QPointer<QIODevice> stream;
    SpeechPcm converter;
    quint64 generation = 0;
    bool active = false;
#else
    enum class Stop { None, Submit, Cancel };
    QProcess recorder;
    Stop requested = Stop::None;
    bool writeFailed = false;
#endif
};
