#pragma once

#include <QByteArray>
#include <QtEndian>

/**
 * Приводит поток PCM16 микрофона к формату диктовки. Граница чтения QIODevice
 * может делить как стереокадр, так и один отсчёт. В памяти хранится не более минуты.
 */
class SpeechPcm {
public:
    static constexpr int outputRate = 16000;
    static constexpr qsizetype maxBytes = outputRate * 2 * 60;

    explicit SpeechPcm(int rate = outputRate, int channels = 1)
        : rate(rate), channels(channels) {}

    bool full() const {
        return pcm.size() >= maxBytes;
    }

    const QByteArray &data() const {
        return pcm;
    }

    /**
     * Учитываем только полные моно- или стереокадры. Для двух каналов суммируем
     * отсчёты с запасом разрядности, затем берём среднее перед сменой частоты.
     */
    void append(const QByteArray &bytes) {
        if (full() || rate < outputRate || (channels != 1 && channels != 2)) {
            return;
        }

        partial.append(bytes);
        const int frame = channels * 2;
        qsizetype offset = 0;
        while (partial.size() - offset >= frame && !full()) {
            const auto *p = partial.constData() + offset;
            int value = qFromLittleEndian<qint16>(p);
            if (channels == 2) {
                value = (value + qFromLittleEndian<qint16>(p + 2)) / 2;
            }

            accumulate(value);
            offset += frame;
        }
        partial.remove(0, offset);
    }

private:
    /**
     * Усредняем по длительности выходного отсчёта. Общая целочисленная шкала
     * сохраняет долю последнего входного отсчёта и для частоты 44,1 кГц.
     */
    void accumulate(int value) {
        int left = outputRate;
        while (left > 0) {
            const int width = qMin(left, rate - filled);
            sum += qint64(value) * width;
            filled += width;
            left -= width;

            if (filled == rate) {
                const auto sample = qToLittleEndian(qint16(sum / rate));
                pcm.append(reinterpret_cast<const char *>(&sample), sizeof(sample));
                sum = 0;
                filled = 0;
            }
        }
    }

    int rate;
    int channels;
    int filled = 0;
    qint64 sum = 0;
    QByteArray partial;
    QByteArray pcm;
};
