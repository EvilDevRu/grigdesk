import QtQuick

// Черновики реплики, эффекта и музыки независимы. При переходе в чат или
// открытии библиотеки окно сохраняет введённый текст и выбранный темп.
QtObject {
    property string text: ""
    property string instruction: ""
    property string length: ""
    property string pace: "normal"

    // Сброс при смене машины очищает и поля, скрытые на текущей вкладке.
    // Длительность привязана к виду звука, голос всегда начинает с обычного темпа.
    function clear(seconds = "") {
        text = ""
        instruction = ""
        length = seconds
        pace = "normal"
    }
}
