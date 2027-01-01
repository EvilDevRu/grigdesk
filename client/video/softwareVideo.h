#pragma once

#include <QQuickPaintedItem>
#include <QVideoFrame>
#include <QVideoSink>

/**
 * Программный рендерер Qt Quick не выводит текстуру VideoOutput. Забираем
 * только последний кадр того же декодера и рисуем его штатными средствами Qt.
 */
class SoftwareVideo : public QQuickPaintedItem {
    Q_OBJECT

public:
    explicit SoftwareVideo(QQuickItem *parent = nullptr)
        : QQuickPaintedItem(parent), sink(new QVideoSink(this)) {
        connect(sink, &QVideoSink::videoFrameChanged, this, [this]() { update(); });
    }

    Q_INVOKABLE QVideoSink *videoSink() {
        return sink;
    }

    // У потока без доступного декодера размер картинки уже известен из заголовка.
    // Наличие кадра проверяем одинаково для программного вывода и VideoOutput.
    Q_INVOKABLE bool hasFrame(QVideoSink *output) const {
        return output && output->videoFrame().isValid();
    }

    void paint(QPainter *painter) override {
        sink->videoFrame().paint(painter, boundingRect(), {});
    }

private:
    // Sink — ребёнок в куче, как у штатного VideoOutput: медиаплагин Qt откладывает
    // удаление связанных объектов через deleteLater. Отложенное освобождение
    // члена-значения при разрушении поверхности даёт неверный free и краш окна.
    QVideoSink *sink;
};
