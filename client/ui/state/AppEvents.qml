import QtQuick

QtObject {
    signal projectChats(string project)
    signal toggleUnread()
    signal compose(var source)
    signal editorDraft(var source)
    signal editorChanges(var source)
    signal settings(string section)
    signal refreshNavigation()
    signal problem(string reason, bool saved)
    signal connectionChanged()
}
