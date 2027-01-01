pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import "../../components"
import "../../theme"

Sheet {
    id: picker
    required property SoundSession studio
    readonly property var labels: studio.labels
    readonly property var item: studio.incoming
    property string category: "speech"

    objectName: "sound-import-sheet"
    targetWidth: Skin.limits.panel
    targetHeight: body.implicitHeight + 2 * padding
    onAboutToShow: category = studio.library ? "speech" : studio.tab
    onClosed: studio.incoming = null

    // Имя файла и идентификатор чата принадлежат плееру, пользователь выбирает
    // только назначение записи. Произвольный путь в форму ввести нельзя.
    function accept() {
        const recording = item
        close()
        if (!recording) {
            studio.showChats()
            return
        }
        studio.send({
            kind: "import",
            "import": {
                chatId: recording.chatId,
                file: recording.file,
                kind: category
            }
        })
    }

    contentItem: ColumnLayout {
        id: body
        spacing: Skin.space.xl

        RowLayout {
            Layout.fillWidth: true
            Caption {
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                text: picker.labels.soundAddChat
                font.pixelSize: Skin.text.panelTitle
                font.weight: Skin.text.strong
            }
            DeskButton {
                symbol: "close"
                description: picker.labels.close
                flatStyle: true
                onClicked: picker.close()
            }
        }
        Caption {
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            text: picker.item?.title || picker.labels.soundImportGuide
            color: picker.item ? Skin.colors.ink : Skin.colors.soft
            wrapMode: Text.Wrap
            maximumLineCount: 6
        }
        Choice {
            objectName: "sound-import-category"
            visible: !!picker.item
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            label: picker.labels.soundCategory
            items: picker.studio.tabs.slice(0, 3)
            value: picker.category
            onPicked: id => picker.category = id
        }
        Caption {
            Layout.fillWidth: true
            visible: !!picker.item
            text: picker.labels.soundImportNote
            color: Skin.colors.muted
            wrapMode: Text.Wrap
        }
        Item { Layout.fillHeight: true }
        RowLayout {
            Layout.fillWidth: true
            Item { Layout.fillWidth: true }
            DeskButton {
                text: picker.labels.cancel
                onClicked: picker.close()
            }
            DeskButton {
                objectName: "sound-import-confirm"
                Layout.minimumWidth: 0
                primary: true
                symbol: picker.item ? "sound" : "chat"
                text: picker.item ? picker.labels.soundImport : picker.labels.soundOpenChat
                enabled: !picker.studio.busy
                onClicked: picker.accept()
            }
        }
    }
}
