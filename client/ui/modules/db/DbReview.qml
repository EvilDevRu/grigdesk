pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../../components"
import "../../theme"

ColumnLayout {
    id: view
    required property var pane
    readonly property var labels: pane.labels
    readonly property var db: pane.db
    readonly property var item: db.request ? pane.detail : null
    readonly property var session: db.sessions.find(s => s.id === item?.sessionId)
    readonly property bool release: item?.phase === "release"
    // Короткое окно прокручивает карточку целиком. Результату оставляем
    // место для заголовков и как минимум двух строк даже при длинном имени.
    readonly property real panelMinHeight: record ? Skin.sizes.row * 3
        : Skin.sizes.row + recipient.implicitHeight + hint.implicitHeight + Skin.sizes.button
            + Skin.space.md * 7 + (release ? Skin.sizes.row + Skin.sizes.field * 5 : Skin.sizes.composer)
    property var record: null
    onRecordChanged: pane.scrollToTop()
    spacing: Skin.space.md

    // Из подробностей возвращаемся к той же выборке. Выход из самой
    // карточки обрабатывает панель и при этом снимает выбор полей.
    function back() {
        if (!record) {
            return false
        }
        record = null
        return true
    }

    Connections {
        target: view.db
        function onRequestIdChanged() {
            view.record = null
            grid.fields = []
        }
    }

    // Идентификатор следующего этапа всегда другой. Кнопки перестают
    // действовать сразу, как только исходная запись исчезла из очереди.
    function decide(allow) {
        if (item && session && !db.watchError) {
            db.send("answer", {
                id: item.pid,
                phase: item.phase,
                allow: allow,
                fields: grid.fields
            })
        }
    }

    DbText {
        visible: !view.item
        text: view.labels.dbExpired
    }
    ColumnLayout {
        visible: !!view.item && !view.record
        spacing: Skin.space.md
        DbCard {
            entry: view.session
            db: view.db
            Layout.fillWidth: true
            enabled: false
        }
        DbText {
            id: recipient
            color: Skin.colors.ink
            font.weight: Skin.text.strong
            text: (view.session?.chatAccess?.title || "") + "  ·  " + (view.item?.chatKey || "")
        }
        DbText {
            id: hint
            text: view.release ? view.labels.dbShareHint : view.labels.dbAskHint
        }
        ScrollView {
            Layout.fillWidth: true
            Layout.fillHeight: !view.release
            Layout.preferredHeight: view.release && !view.item?.params?.length
                ? Skin.sizes.row : Skin.sizes.composer
            Layout.minimumHeight: Skin.sizes.button
            clip: true
            TextArea {
                readOnly: true
                selectByMouse: true
                textFormat: TextEdit.PlainText
                wrapMode: TextEdit.Wrap
                color: Skin.colors.ink
                font.family: Skin.text.family
                font.pixelSize: Skin.text.body
                text: view.item ? view.item.query + (view.item.params?.length
                    ? "\n\n" + view.labels.dbParams + "\n" + JSON.stringify(view.item.params) : "") : ""
                background: FieldSurface {}
            }
        }
        DbGrid {
            id: grid
            visible: view.release
            Layout.fillHeight: true
            Layout.fillWidth: true
            result: view.item?.preview || null
            labels: view.labels
            review: true
            onPicked: row => view.record = row
        }

        RowLayout {
            spacing: Skin.space.sm
            DeskButton {
                objectName: "db-deny"
                text: view.release ? view.labels.dbWithhold : view.labels.dbDeny
                onClicked: view.decide(false)
            }
            DeskButton {
                objectName: "db-approve"
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                primary: true
                text: view.release ? view.labels.dbShare + " (" + grid.fields.length + ")"
                    : view.labels.dbExecuteOnce
                enabled: !view.db.watchError && !!view.session && (!view.release
                    || (!!view.item?.preview && (!grid.visibleRows.length || !!grid.fields.length)))
                onClicked: view.decide(true)
            }
        }
    }
    DbRecord {
        Layout.fillHeight: true
        Layout.fillWidth: true
        visible: !!view.record && !!view.item
        pane: view.pane
        names: grid.names
        record: view.record
        onClose: view.record = null
    }
    Item {
        visible: !view.item
        Layout.fillHeight: true
    }
}
