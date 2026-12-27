pragma ComponentBehavior: Bound
import QtQuick
import "../../components"
import "../../theme"

Column {
    id: picture
    required property var desk
    required property var part
    readonly property var labels: desk.labels
    readonly property string sourcePath: part.path
    // Позднее уточнение пути может обновить раскрытый шаг. При смене чата
    // адрес прежнего делегата не должен уйти в запрос нового разговора.
    property string ownerChat: ""
    property bool deferred: !!part.deferred
    readonly property url resource: ownerChat && ownerChat === desk.chatId
        ? desk.readers.history.chatImage(picture, ownerChat, sourcePath) : ""
    readonly property bool pending: deferred && !!resource.toString()
    readonly property bool ready: preview.status === Image.Ready
        && (preview.sourceSize.width > 1 || preview.sourceSize.height > 1)
    readonly property string title: part.alt
        || (ready || pending ? labels.chatImage : labels.chatImageMissing)
    readonly property bool viewing: desk.imageViewer.frame === preview

    objectName: "messageImage"
    spacing: Skin.space.sm
    // Пока размеры неизвестны, оставляем место под превью. Поздний рост нескольких
    // картинок подряд вытеснял последнюю реплику и заново запускал их загрузку.
    topPadding: preview.status === Image.Loading ? Skin.sizes.chatImage + (part.alt ? spacing : 0) : 0

    /**
     * Тело ответа может запросить размеры до завершения создания самой картинки.
     * Оба пути закрепляют исходный чат и измеряют колонку с учётом загрузки.
     */
    function prepareLayout() {
        if (!ownerChat) {
            ownerChat = desk.chatId
        }

        picture.forceLayout()
    }

    Component.onCompleted: prepareLayout()
    onResourceChanged: {
        if (viewing) {
            desk.imageViewer.close()
        }
    }

    Item {
        id: frame
        width: parent.width
        readonly property real fittedHeight: picture.ready
            ? preview.sourceSize.height * Math.min(1, width / preview.sourceSize.width) : 0
        height: Math.max(Skin.sizes.row, Math.min(Skin.sizes.chatImage, fittedHeight))
        visible: picture.ready
        objectName: "chatOpenImage"
        activeFocusOnTab: picture.ready
        Accessible.role: Accessible.Button
        Accessible.name: picture.labels.chatImageOpen + " · " + picture.title
        Accessible.onPressAction: picture.desk.imageViewer.frame = preview
        Keys.onReturnPressed: picture.desk.imageViewer.frame = preview
        Keys.onSpacePressed: picture.desk.imageViewer.frame = preview

        Image {
            id: preview
            objectName: "chatImageFrame"
            parent: picture.viewing ? picture.desk.imageViewer.surface : frame
            anchors.centerIn: parent
            width: picture.viewing ? parent.width : Math.min(parent.width, sourceSize.width)
            height: picture.viewing ? parent.height : Math.min(parent.height, sourceSize.height)
            visible: picture.ready
            source: picture.deferred ? "" : picture.resource
            asynchronous: true
            cache: false
            fillMode: Image.PreserveAspectFit
            Accessible.name: picture.title
        }
        HoverHandler {
            cursorShape: Qt.PointingHandCursor
        }
        TapHandler {
            onTapped: picture.desk.imageViewer.frame = preview
        }
    }
    DeskButton {
        objectName: picture.pending ? "chatLoadImage" : ""
        visible: picture.pending
        anchors.horizontalCenter: parent.horizontalCenter
        flatStyle: true
        text: picture.labels.chatImageLoad
        symbol: "download"
        onClicked: picture.deferred = false
    }
    Caption {
        visible: !!picture.part.alt || !picture.ready && preview.status !== Image.Loading
        width: parent.width
        text: picture.title
        color: Skin.colors.muted
        font.pixelSize: Skin.text.caption
        horizontalAlignment: Text.AlignHCenter
        wrapMode: Text.Wrap
        elide: Text.ElideNone
    }
}
