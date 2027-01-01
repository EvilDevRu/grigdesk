#pragma once

#include "speechPcm.h"

#include <QTemporaryFile>
#include <limits>
#include <memory>
#include <utility>

// Ограничение относится к одному WAV на сервере. До «Стоп» звук остаётся
// на устройстве, и размер буфера в памяти не зависит от длины диктовки.
class SpeechRecording {
public:
    static constexpr int partBytes = 2 << 20;

    /**
     * Короткая запись не попадает на диск. При переходе через границу запроса
     * переносим накопленные отсчёты в удаляемый при закрытии временный файл.
     */
    bool append(const QByteArray &pcm) {
        if (!file && buffer.size() + pcm.size() <= partBytes) {
            buffer.append(pcm);
            return true;
        }

        if (!file) {
            file = std::make_unique<QTemporaryFile>();
            if (!file->open() || file->write(buffer) != buffer.size()) {
                return false;
            }
            buffer.clear();
        }
        return file->write(pcm) == pcm.size();
    }

    bool rewind() {
        return !file || (file->flush() && file->seek(0));
    }

    bool more() const {
        return file && file->size() - file->pos() >= 2;
    }

    /**
     * После остановки читаем по одной части. Короткий хвост нельзя отправить
     * отдельным запросом, поэтому оставляем на последнюю часть хотя бы пять секунд.
     * Непарный байт при остановке parec не образует отсчёт.
     */
    QByteArray take() {
        if (!file) {
            buffer.truncate(buffer.size() & ~qsizetype(1));
            return std::move(buffer);
        }

        const auto remaining = (file->size() - file->pos()) & ~qint64(1);
        const auto count = qMin<qint64>(remaining, partBytes);
        auto part = file->read(count);
        if (part.size() != count) {
            return {};
        }
        if (remaining > count) {
            const auto end = qMin<qint64>(count, remaining - 5 * bytesPerSecond);
            const auto split = quietPoint(part, end);
            if (!file->seek(file->pos() - count + split)) {
                return {};
            }
            part.truncate(split);
        }
        return part;
    }

private:
    static constexpr int bytesPerSecond = SpeechPcm::outputRate * 2;

    /**
     * Чтобы реже разрезать слова, в последние пять секунд перед границей
     * ищем самый тихий отрезок в 100 мс и делим звук посередине него.
     */
    static int quietPoint(const QByteArray &pcm, int end) {
        constexpr int window = bytesPerSecond / 10;
        int split = end;
        qint64 best = std::numeric_limits<qint64>::max();
        for (int start = end - window; start >= end - 5 * bytesPerSecond; start -= window) {
            qint64 energy = 0;
            for (int i = start; i < start + window; i += 2) {
                const int sample = qFromLittleEndian<qint16>(pcm.constData() + i);
                energy += sample * sample;
            }
            if (energy < best) {
                best = energy;
                split = start + window / 2;
            }
        }
        return split;
    }

    QByteArray buffer;
    std::unique_ptr<QTemporaryFile> file;
};
