#include "highlight.h"

#include <QFileInfo>
#include <QRegularExpression>
#include <QTextDocument>

#ifdef GRIGDESK_KSYNTAX
#include <KSyntaxHighlighting/Definition>
#include <KSyntaxHighlighting/Repository>
#include <KSyntaxHighlighting/SyntaxHighlighter>
#include <KSyntaxHighlighting/Theme>
#endif

namespace {

/**
 * В сборке только с Qt тип определяется по имени. Обозначение языка
 * используется и в строке состояния, и при выборе правил комментариев.
 */
QString fallbackName(const QString &path) {
    static const QHash<QString, QString> languages{
        {"php", "PHP"}, {"phtml", "PHP"}, {"js", "JavaScript"}, {"jsx", "JSX"},
        {"ts", "TypeScript"}, {"tsx", "TSX"}, {"mjs", "JavaScript"}, {"cjs", "JavaScript"},
        {"vue", "Vue"}, {"qml", "QML"}, {"go", "Go"}, {"py", "Python"}, {"rb", "Ruby"},
        {"css", "CSS"}, {"scss", "SCSS"}, {"html", "HTML"}, {"htm", "HTML"}, {"xml", "XML"},
        {"sql", "SQL"}, {"json", "JSON"}, {"yaml", "YAML"}, {"yml", "YAML"}, {"toml", "TOML"},
        {"sh", "Bash"}, {"bash", "Bash"}, {"java", "Java"}, {"kt", "Kotlin"}, {"rs", "Rust"},
        {"c", "C"}, {"h", "C++"}, {"cc", "C++"}, {"cpp", "C++"}, {"hpp", "C++"},
        {"cs", "C#"}, {"md", "Markdown"}, {"diff", "Diff"}, {"patch", "Diff"}
    };
    return languages.value(QFileInfo(path).suffix().toLower());
}

/**
 * Упрощённая палитра нужна на Android и в минимальной поставке Linux.
 * Токены проходят один раз слева направо, строки скрывают комментарии.
 */
class NativeHighlight final : public QSyntaxHighlighter {
    QRegularExpression tokens;
    const QString name;
    const bool light;
    QString endComment;

    QColor ink(const char *normal, const char *bright) const {
        return QColor(QLatin1String(light ? bright : normal));
    }

public:
    NativeHighlight(QTextDocument *document, const QString &language, bool day)
        : QSyntaxHighlighter(document), name(language), light(day) {
        const bool shell = name == "Python" || name == "Bash" || name == "YAML"
            || name == "Ruby" || name == "TOML";
        const bool markup = name == "HTML" || name == "XML" || name == "Vue";
        const bool sql = name == "SQL";
        const QString prefix = shell ? "#" : sql ? "--" : name == "PHP" ? "(?://|#)" : "//";
        const QString start = shell ? "(?!)" : markup ? "<!--" : "/\\*";
        endComment = markup ? "-->" : "*/";
        const auto pattern = QStringLiteral(
            R"code((%1.*|%2)|("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|`[^`]*`)|)code"
            R"code((\b(?:0x[\da-fA-F]+|[0-9][0-9_.]*)\b)|(\$[\w]+)|)code"
            R"code((\b(?:async|await|extends|implements|import|from|as|export|default|package|func|)code"
            R"code(function|final|static|case|break|continue|throw|protected|private|public|return|)code"
            R"code(var|val|let|const|new|in|of|try|catch|finally|if|else|elif|for|while|range|switch|)code"
            R"code(type|struct|class|interface|enum|namespace|use|this|self|def|fn|include|require|)code"
            R"code(int|bool|string|void|true|false|null|nil|None|True|False|go|defer|chan|map|)code"
            R"code(select|where|join|order|by|group|and|or|update|delete|insert|into|table|values)\b)|)code"
            R"code((\b[\w]+(?=\s*\())|(\b[A-Z][\w]*\b)|([a-zA-Z_-]+(?=\s*[:=])))code");
        tokens.setPattern(pattern.arg(prefix, start));
        if (sql) {
            tokens.setPatternOptions(QRegularExpression::CaseInsensitiveOption);
        }
    }

    /**
     * Состояние относится к одному блоку документа. Изменение границы
     * многострочного комментария пересчитывает только зависимые строки.
     */
    void highlightBlock(const QString &text) override {
        if (text.size() > 32000) {
            return;
        }

        const QColor comment = ink("#8796af", "#637185");
        const QColor string = ink("#8ad5a6", "#16653b");
        const QColor number = ink("#72d3c3", "#0b7169");
        const QColor keyword = ink("#ffba76", "#974300");
        const QColor type = ink("#bbaaff", "#6045be");
        const QColor call = ink("#f4d791", "#745002");
        const QColor field = ink("#91c7ff", "#205c9f");
        const QColor palette[] = {comment, string, number, field, keyword, call, type, field};
        int pos = 0;
        bool inside = previousBlockState() == 1;
        setCurrentBlockState(0);

        if (name == "Markdown" || name == "Diff") {
            if (text.startsWith('#') || text.startsWith("@@")) {
                setFormat(0, text.size(), type);
            } else if (text.startsWith('+') || text.startsWith('-')) {
                setFormat(0, text.size(), text.startsWith('+') ? string : keyword);
            }
            return;
        }

        while (pos < text.size()) {
            if (inside) {
                const auto end = text.indexOf(endComment, pos);
                if (end < 0) {
                    setFormat(pos, text.size() - pos, comment);
                    setCurrentBlockState(1);
                    return;
                }
                setFormat(pos, end + endComment.size() - pos, comment);
                pos = end + endComment.size();
                inside = false;
                continue;
            }

            const auto match = tokens.match(text, pos);
            if (!match.hasMatch()) {
                break;
            }
            const auto part = match.lastCapturedIndex();
            const auto token = match.capturedView();
            setFormat(match.capturedStart(), match.capturedLength(), palette[part - 1]);
            pos = match.capturedEnd();
            if (part == 1 && (token == u"/*" || token == u"<!--")) {
                inside = true;
                setCurrentBlockState(1);
            }
        }
        setCurrentBlockState(inside ? 1 : 0);
    }
};
}

/**
 * На обычной сборке используем полные определения Kate. Общий репозиторий
 * создаётся только при первом документе и не сканируется заново на каждой вкладке.
 */
QSyntaxHighlighter *highlightSource(QTextDocument *document, const QString &path,
                                   bool light, QString &language) {
#ifdef GRIGDESK_KSYNTAX
    using namespace KSyntaxHighlighting;
    static Repository repository;
    const auto definition = repository.definitionForFileName(path);
    if (definition.isValid()) {
        auto *highlighter = new SyntaxHighlighter(document);
        highlighter->setDefinition(definition);
        const auto preferred = repository.theme(light ? "GitHub Light" : "ayu Dark");
        const auto fallback = light ? Repository::LightTheme : Repository::DarkTheme;
        highlighter->setTheme(preferred.isValid() ? preferred : repository.defaultTheme(fallback));
        language = definition.name() == "PHP (HTML)" ? "PHP" : definition.name();
        return highlighter;
    }
#endif
    language = fallbackName(path);
    return language.isEmpty() ? nullptr : new NativeHighlight(document, language, light);
}
