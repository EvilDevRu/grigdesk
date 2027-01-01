#include "microphone.h"

void Microphone::discardParts() {
    audio = SpeechRecording();
}

/**
 * До остановки ни одна часть не передаётся распознавателю. После отмены
 * или ошибки записи освобождаем весь звук, включая временный файл.
 */
void Microphone::finish(bool discard) {
    if (discard || !audio.rewind()) {
        discardParts();
        emit captured({}, discard, false);
        return;
    }

    nextPart();
}

/**
 * Клиент запрашивает продолжение только после ответа на предыдущую часть.
 * Последнее чтение закрывает временный файл до отправки завершающего запроса.
 */
void Microphone::nextPart() {
    const auto pcm = audio.take();
    const bool more = !pcm.isEmpty() && audio.more();
    if (!more) {
        discardParts();
    }

    emit captured(QString::fromLatin1(pcm.toBase64()), false, more);
}
