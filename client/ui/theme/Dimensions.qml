import QtQuick

QtObject {
    readonly property int settingsWidth: 1144
    readonly property int settingsHeight: 840
    readonly property int settingsMenu: 252
    readonly property int settingsEntry: touch ? menuItem : 36
    readonly property int settingsTab: 46
    readonly property int settingsFooter: touch ? 68 : 64
    readonly property int settingsLine: touch ? 70 : 70 + step * 4
    readonly property int agentVersion: 130
    readonly property int agentModels: 112
    readonly property int agentAccess: 86
    readonly property int agentAction: 125
    readonly property int themeTile: 122
    readonly property int themeSmall: 102
    readonly property int settingsChoice: 255
    readonly property int settingsHint: 640
    readonly property int startupWidth: 540
    readonly property int startupHeight: 360
    readonly property int startupAction: 54
    readonly property int startupForm: 420
    readonly property int startupHint: 284
    readonly property int startupLogo: 152
    readonly property int pairingArtWidth: 390
    readonly property int pairingArtHeight: 260
    readonly property int machineIcon: 26
    readonly property int connectionMenu: 352
    required property bool touch
    required property int density
    readonly property int step: density - 1
    readonly property int heading: 60 + step * 6
    // Нижняя линия входит в высоту шапки. Рядом стоящие панели делят
    // одну горизонталь даже при разной плотности кнопок и полей.
    readonly property int headingRow: heading - border
    readonly property int listTabs: Math.max(navigation, button)
    readonly property int button: touch ? 44 : 34 + step * 2
    readonly property int field: touch ? 44 : 36 + step * 4
    readonly property int row: 62 + step * 10
    readonly property int shortRow: 46 + step * 4
    readonly property int group: 35 + step * 4
    readonly property int panelGroup: 38 + step * 4
    readonly property int formRow: 50 + step * 4
    readonly property int formField: 196
    readonly property int narrowField: 139
    readonly property int choiceWidth: 188
    readonly property int dockerMenu: 244
    readonly property int dockerFilter: 166
    readonly property int dockerPorts: 128
    readonly property int dockerChart: 122 + step * 6
    readonly property int dockerCompactChart: 90
    readonly property int dockerLogTime: 76
    readonly property int dockerLogLevel: 50
    readonly property int dockerLogLine: touch ? 34 : 25 + step * 2
    readonly property int dockerChartTop: 36
    readonly property int dockerChartSmallTop: 46
    readonly property int projectDirectory: 304
    readonly property int projectMin: 260
    readonly property int projectMax: 405
    readonly property int projectBranch: 168
    readonly property int projectChanges: 150
    readonly property int projectActions: 400
    readonly property int sshDirectory: 316
    readonly property int dbWindowWidth: 1120
    readonly property int dbWindowHeight: 780
    readonly property int dbDirectory: 242
    readonly property int dbInspector: 298
    readonly property int dbTab: 218
    readonly property int dbLimit: 94
    readonly property int sandboxList: 400
    readonly property int sandboxMinList: 318
    readonly property int sandboxLog: 156
    readonly property int sandboxModal: 560
    readonly property int telegramDirectory: 306
    readonly property int telegramRule: 336
    readonly property int telegramSettings: 868
    readonly property int telegramHeader: 72 + step * 6
    readonly property int telegramBubble: 630
    readonly property int inboxDirectory: 390
    readonly property int inboxMinDirectory: 316
    readonly property int choicePopupMaxHeight: 260
    readonly property int swatch: 27
    readonly property int smallSwatch: 23
    readonly property int navigation: 42
    readonly property int fileRow: touch ? 42 : 29 + step * 3
    readonly property int editorBar: touch ? 50 : 44 + step * 3
    readonly property int navigatorWidth: 276
    readonly property int editorMin: 440
    readonly property int editorScopeWidth: 684
    readonly property int editorScopeRow: touch ? 48 : 40 + step * 4
    readonly property int editorScopeAction: 110
    readonly property int editorWithChat: 500
    readonly property int terminalMin: 224 + step * 12
    readonly property int agentWidth: 374
    readonly property int editorGutter: 64
    readonly property int menuItem: 44
    readonly property int contextMenuWidth: 236
    readonly property int contextMenuRow: touch ? menuItem : 28 + step * 2
    readonly property int toolsMenuWidth: 184
    readonly property int toolsMenuRow: touch ? menuItem : 36 + step * 2
    readonly property int bar: touch ? 48 : 41
    readonly property int resourceButton: 132
    readonly property int resourceTrack: 46
    readonly property int resourcePanel: 364
    readonly property int phoneBar: 60
    readonly property int border: 1
    readonly property int emphasis: 2
    readonly property real disabled: 0.48
    readonly property real disabledPrimary: 0.58
    readonly property int dot: 7
    readonly property int separator: 16
    readonly property int mark: 3
    readonly property int progress: 7
    readonly property int usageWidth: 552
    readonly property int usageProvider: 161
    readonly property int usagePeriod: 74
    readonly property int usageReset: 88
    readonly property int usageLine: 24 + step * 2
    readonly property int switchArea: 48
    readonly property int switchWidth: 44
    readonly property int switchHeight: 24
    readonly property int switchSlimWidth: 30
    readonly property int switchSlimHeight: 17
    readonly property int grab: touch ? 14 : 8
    readonly property int compactWindowButton: 34
    readonly property int windowButton: 43
    readonly property int composer: 114 + step * 8
    readonly property int contextRing: 96
    readonly property int compactComposer: 104 + step * 8
    readonly property int expandedComposer: 232 + step * 8
    readonly property int sendButton: touch ? 44 : 36
    readonly property int attachments: 42
    readonly property int chatFiles: 310
    readonly property int chatImage: 360
    // Предел кадра просмотрщика неотправленного вложения, как у картинок ленты.
    readonly property int imagePreview: 2048
    readonly property int imageGallery: 320
    readonly property int attachmentThumb: 24
    readonly property int chatNode: 96
    readonly property int noticeLine: 22
    readonly property int notificationBadge: 15
    readonly property int notificationWidth: 450
    readonly property int toastWidth: 384
    readonly property int sshApproval: 364 + step * 4
    readonly property int modelPickerWidth: 628
    readonly property int modelPickerHeight: 434 + step * 20
    readonly property int modelGroupWidth: 188
    readonly property int modelRow: touch ? 48 : 42 + step * 4
    readonly property int modelDetailRow: modelRow + 10
    readonly property int modelSummary: 215
    readonly property int accessSummary: 168
    readonly property int replySummary: 224
    readonly property int replyWidth: 532
    readonly property int accessWidth: 502
    readonly property int optionHeader: 58 + step * 4
    // В проекте с несколькими репозиториями папки и ветки стоят рядом.
    // Для списка оставляем целое число строк при любой плотности.
    readonly property int workspacePickerWidth: 464
    readonly property int workspaceFoldersWidth: 656
    readonly property int workspaceRepoWidth: 256
    readonly property int workspaceRow: touch ? 48 : 40 + step * 4
    readonly property int workspaceList: workspaceRow * 9
    readonly property int workspaceEmpty: 112
    readonly property int workspaceHeader: 34
    readonly property int workspaceProjectRow: touch ? 56 : 54 + step * 4

    readonly property int taskRow: 70 + step * 6
    readonly property int taskPhone: 102 + step * 8
    readonly property int taskDetail: 400
    readonly property int taskStatus: 144
    readonly property int taskDue: 128
    readonly property int taskSession: 218
    readonly property int timerReference: 72
    readonly property int taskPerson: 62
    readonly property int taskColumn: 250
    readonly property int taskColumnHead: 50 + step * 4
    readonly property int taskCard: 158 + step * 6
    readonly property int taskSource: 20
    readonly property int taskTools: 328
    readonly property int taskBadge: 19
    readonly property int taskFooter: 38 + step * 4
    readonly property int taskEditor: 112

    readonly property int githubContent: 1000
    readonly property int githubRule: 352
    readonly property int githubArtwork: 360

    readonly property int routesShelf: 316
    readonly property int routesPreview: 960
    readonly property int routeContent: 720
    readonly property int routePrompt: 118 + step * 6
    readonly property int pipelineQueue: 366
    readonly property int pipelineReading: 876
    readonly property int pipelineCheckpoint: 19 + step * 2
    readonly property int pipelinePitch: 106 + step * 4
    readonly property int pipelineMore: 80
    readonly property int pipelineInset: 40
    readonly property int pipelineRow: 80 + step * 6
    readonly property int pipelineNode: 46 + step * 2
    readonly property int pipelineDot: 24 + step * 2
    readonly property int pipelineStep: 116 + step * 6
    readonly property int pipelineFold: 152 + step * 8
    readonly property int pipelineStrip: 182 + step * 8
    readonly property int pipelineSheet: 1160
    readonly property int pipelineMap: 765
    readonly property int pipelineCell: 166
    readonly property int pipelineResult: 304
    readonly property int pipelineFacts: 248
    readonly property int pipelinePrompt: 516
    readonly property int pipelineDecision: 92 + step * 4
    readonly property int pipelineTabs: 52 + step * 4

    readonly property int soundWorkspace: 1600
    readonly property int soundText: 148 + step * 12
    readonly property int soundDirection: 84 + step * 8
    readonly property int soundAction: touch ? 50 : 48 + step * 4

    readonly property int meetingWidth: 1032
    readonly property int videoStep: 22 + step * 2
    readonly property int videoTimeline: touch ? 44 : 39
    readonly property int videoPoster: 68
    readonly property int videoDrop: 186 + step * 8
    readonly property int videoTime: 58
    readonly property int videoDraft: touch ? 52 : 46 + step * 4
    readonly property int videoDrafts: 320
    readonly property int videoEvidence: 410
    readonly property int videoText: 148
    readonly property int videoHint: 108
    readonly property int videoStepArrow: 36
    readonly property int videoVolume: 88

    readonly property int icon: 18
    readonly property int iconButton: 17
    readonly property int iconSmall: 16
    readonly property int iconDetail: 14
    readonly property int iconArrow: 12
    readonly property int iconTitle: 20
    readonly property int iconAction: 21
    readonly property real stroke: 1.6
    readonly property real strongStroke: stroke * 2
    readonly property int avatar: 34
    readonly property int avatarRow: 29
    readonly property int avatarSmall: 25
    readonly property int avatarGroup: 21
    // Бейдж исполнителя на аватаре проекта в строке списка чатов и кольцо работы вокруг него.
    readonly property int agentBadge: 16
    readonly property int agentBadgeIcon: 12
    readonly property int agentBadgeRing: 20
}
