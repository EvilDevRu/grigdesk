import QtQuick

Image {
    objectName: "wordmark"
    height: width * 256 / 2488
    fillMode: Image.PreserveAspectFit
    sourceSize.width: Math.ceil(2 * width * Screen.devicePixelRatio)
    mipmap: true
    Accessible.role: Accessible.StaticText
    Accessible.name: "GrigDesk"
}
