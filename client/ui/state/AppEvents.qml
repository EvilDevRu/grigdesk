import QtQuick

QtObject {
    signal projectChats(string project)
    signal toggleUnread()
    signal compose(var source)
    signal settings(string section)
    signal refreshNavigation()
    signal viewBrowser()
    signal problem(string reason, bool saved)
    signal shelfChanged()
    signal connectionChanged()
}
