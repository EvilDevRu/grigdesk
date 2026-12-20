#pragma once

#include <QSyntaxHighlighter>

QSyntaxHighlighter *highlightSource(QTextDocument *document, const QString &path,
                                   bool light, QString &language);
