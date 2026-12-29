#include "microphone.h"

/**
 * Захватываем моно PCM только по нажатию. Запись ограничена минутой, целиком
 * остаётся в памяти и уничтожается при отмене или закрытии окна.
 */
Microphone::Microphone(QObject *parent) : QObject(parent) {
    limit.setSingleShot(true);
    connect(&limit, &QTimer::timeout, this, [this]() {
        stop(false);
    });
    connect(&recorder, &QProcess::errorOccurred, this, [this](QProcess::ProcessError error) {
        if (error == QProcess::FailedToStart) {
            limit.stop();
            emit captured({}, false);
        }
    });
    connect(&recorder, &QProcess::finished, this, [this]() {
        limit.stop();
        auto data = recorder.readAllStandardOutput();
        emit captured(cancelled ? QString() : QString::fromLatin1(data.toBase64()), cancelled);
    });
}

Microphone::~Microphone() {
    recorder.disconnect(this);
    if (recorder.state() != QProcess::NotRunning) {
        recorder.kill();
        recorder.waitForFinished();
    }
}

/**
 * Для интеграции с PulseAudio и PipeWire используется системный клиент parec.
 * Пользовательские строки и данные чата не попадают в аргументы процесса.
 */
void Microphone::start() {
    if (recorder.state() != QProcess::NotRunning) {
        return;
    }
    cancelled = false;
    recorder.start(QStringLiteral("parec"), {"--raw", "--format=s16le", "--rate=16000", "--channels=1"});
    limit.start(60000);
}

void Microphone::stop(bool discard) {
    cancelled = discard;
    recorder.kill();
}
