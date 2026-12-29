#include "microphone.h"

#include <QAudioDevice>
#include <QAudioSource>
#include <QGuiApplication>
#include <QIODevice>
#include <QMediaDevices>
#include <QPermission>

/**
 * Предпочитаем сразу получать формат сервера. На устройствах с фиксированной
 * частотой используем родную частоту микрофона и понижаем её при чтении.
 */
static QAudioFormat inputFormat(const QAudioDevice &device) {
    QAudioFormat format;
    format.setSampleFormat(QAudioFormat::Int16);
    for (const int channels : {1, 2}) {
        format.setChannelCount(channels);
        for (const int rate : {SpeechPcm::outputRate, device.preferredFormat().sampleRate(), 48000, 44100}) {
            format.setSampleRate(rate);
            if (rate >= SpeechPcm::outputRate && device.isFormatSupported(format)) {
                return format;
            }
        }
    }
    return {};
}

/**
 * Ограничиваем и длительность захвата, и размер буфера. При сворачивании
 * окна данные уничтожаются до обращения к серверному распознавателю.
 */
Microphone::Microphone(QObject *parent) : QObject(parent) {
    limit.setSingleShot(true);
    connect(&limit, &QTimer::timeout, this, [this]() {
        stop(false);
    });
    connect(qGuiApp, &QGuiApplication::applicationStateChanged, this, [this](Qt::ApplicationState state) {
        if (source && state != Qt::ApplicationActive) {
            stop(true);
        }
    });
}

Microphone::~Microphone() {
    closeInput();
}

/**
 * Диалог разрешений асинхронный. Позднее разрешение не должно запускать
 * запись после отмены, перехода в другой разговор или новой попытки.
 */
void Microphone::start() {
    if (active) {
        return;
    }
    active = true;
#ifdef Q_OS_WIN
    openInput();
#else
    const auto request = ++generation;
    const QMicrophonePermission permission;
    if (qGuiApp->checkPermission(permission) == Qt::PermissionStatus::Granted) {
        openInput();
        return;
    }

    qGuiApp->requestPermission(permission, this, [this, request](const QPermission &reply) {
        if (!active || request != generation) {
            return;
        }
        if (reply.status() != Qt::PermissionStatus::Granted) {
            failed();
            return;
        }
        openInput();
    });
#endif
}

/**
 * Захват разрешён только в активном приложении. Выбор входа выполняется
 * после выдачи разрешения, так как до этого устройство может отсутствовать.
 */
void Microphone::openInput() {
    if (QGuiApplication::applicationState() != Qt::ApplicationActive) {
        stop(true);
        return;
    }

    const auto device = QMediaDevices::defaultAudioInput();
    const auto format = inputFormat(device);
    if (device.isNull() || !format.isValid()) {
        failed();
        return;
    }

    recording = SpeechPcm(format.sampleRate(), format.channelCount());
    source = new QAudioSource(device, format, this);
    stream = source->start();
    if (!stream || source->state() == QtAudio::StoppedState) {
        failed();
        return;
    }

    connect(source, &QAudioSource::stateChanged, this, [this](QtAudio::State state) {
        if (state == QtAudio::StoppedState) {
            failed();
        }
    });
    connect(stream, &QIODevice::readyRead, this, &Microphone::readInput);
    limit.start(60000);
}

/**
 * Даже при задержке интерфейса читаем небольшими блоками и останавливаем
 * микрофон сразу после заполнения минутного буфера.
 */
void Microphone::readInput() {
    while (stream && stream->bytesAvailable() > 0 && !recording.full()) {
        const auto chunk = stream->read(16384);
        if (chunk.isEmpty()) {
            break;
        }
        recording.append(chunk);
    }

    if (recording.full()) {
        stop(false);
    }
}

/**
 * Отключаем обработчики до stop, чтобы его сигнал о смене состояния
 * не превратил штатную остановку в ошибку и не завершил следующую запись.
 */
void Microphone::closeInput() {
    active = false;
    limit.stop();
    if (stream) {
        stream->disconnect(this);
        stream.clear();
    }
    if (source) {
        source->disconnect(this);
        source->stop();
        source->deleteLater();
        source = nullptr;
    }
    recording = SpeechPcm();
}

void Microphone::failed() {
    closeInput();
    emit captured({}, false);
}

/**
 * Отмена во время ожидания разрешения равнозначна отмене в чате.
 * Текстовая форма PCM создаётся только для явно завершённой записи.
 */
void Microphone::stop(bool discard) {
    if (!active) {
        return;
    }

    const bool cancelled = discard || !source;
    const auto pcm = cancelled ? QString() : QString::fromLatin1(recording.data().toBase64());
    closeInput();
    emit captured(pcm, cancelled);
}
