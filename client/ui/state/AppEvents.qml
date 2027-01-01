import QtQuick

QtObject {
    signal projectEditor(string project, string repo, string root, bool changes)
    signal projectChats(string project)
    property bool soundEnabled: false
    signal audioToStudio(string chatId, string file, string title)
    signal compose(var source)
    signal editorDraft(var source)
    signal editorChanges(var source)
    signal editorWorkspace(string project, string repo, string path, var repos)
    signal treesChanged(string project, string repo)
    signal settings(string section)
    signal openGuide(string article, string fragment)
    signal viewBrowser()
    signal openInbox(var target)
    signal openBoardTask(var task)
    signal presentTask(var task)
    signal problem(string reason, bool saved)
    signal shelfChanged()
    signal connectionChanged()
    signal stageCommand(string text)
    signal quoteSelection(string chatId, string text)
    signal undoQuote(string chatId)
    signal dismissQuote(string chatId)
}
