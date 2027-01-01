import QtQuick

// Открытые разделы получают только общие справочники и текущий выбор.
// Запрос выдержек возвращает копии строк без доступа к модели переписки.
QtObject {
    required property Catalog catalog
    required property string project
    required property bool writing
    required property bool canStartChat
    required property string newChatStatus
    required property var excerpts
}
