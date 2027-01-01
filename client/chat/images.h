#pragma once

#include <QImage>

class QQmlApplicationEngine;
class PageReader;

void installImages(QQmlApplicationEngine &engine, PageReader *history, PageReader *settings);
QImage decodeChatImage(const QByteArray &data);
