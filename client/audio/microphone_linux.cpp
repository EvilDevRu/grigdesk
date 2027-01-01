#include "microphone.h"

/**
 * Читаем моно PCM по мере поступления, чтобы QProcess не накапливал запись
 * целиком. После остановки забираем остаток из канала перед расшифровкой.
 */
Microphone::Microphone(QObject *parent) : QObject(parent) {
    connect(&recorder, &QProcess::readyReadStandardOutput, this, [this]() {
        if (requested != Stop::Cancel && !writeFailed && !audio.append(recorder.readAllStandardOutput())) {
            writeFailed = true;
            recorder.kill();
        }
    });
    connect(&recorder, &QProcess::errorOccurred, this, [this](QProcess::ProcessError error) {
        if (error == QProcess::FailedToStart) {
            emit captured({}, requested == Stop::Cancel, false);
        }
    });
    connect(&recorder, &QProcess::finished, this, [this]() {
        const auto tail = recorder.readAllStandardOutput();
        // Самостоятельный выход parec не означает согласие отправить запись.
        if (requested != Stop::Submit || writeFailed || !audio.append(tail)) {
            discardParts();
            emit captured({}, requested == Stop::Cancel, false);
            return;
        }
        finish(false);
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
    discardParts();
    writeFailed = false;
    requested = Stop::None;
    recorder.start(QStringLiteral("parec"), {"--raw", "--format=s16le", "--rate=16000", "--channels=1"});
}

void Microphone::stop(bool discard) {
    requested = discard ? Stop::Cancel : Stop::Submit;
    recorder.kill();
}
