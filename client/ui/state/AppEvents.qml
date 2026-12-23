import QtQuick

QtObject {
    signal projectEditor(string project, string repo, string root, bool changes)
    signal projectChats(string project)
    signal toggleUnread()
    signal compose(var source)
    signal editorDraft(var source)
    signal editorChanges(var source)
    signal editorWorkspace(string project, string repo, string path, var repos)
    signal treesChanged(string project, string repo)
    signal settings(string section)
    signal refreshNavigation()
    signal viewBrowser()
    signal openInbox(var target)
    signal presentTask(var task)
    signal problem(string reason, bool saved)
    signal shelfChanged()
    signal connectionChanged()
    signal stageCommand(string text)
    signal quoteSelection(string chatId, string text)
    signal undoQuote(string chatId)
    signal dismissQuote(string chatId)
}
