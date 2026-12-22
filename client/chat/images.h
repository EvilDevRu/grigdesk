#pragma once

#include <QImage>

class QQmlApplicationEngine;
class PageReader;

void installChatImages(QQmlApplicationEngine &engine, PageReader *history);
QImage decodeChatImage(const QByteArray &data);
