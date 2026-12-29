cmake_minimum_required(VERSION 3.22)
# Меняется только номер технической сборки отдельного Qt-клиента.
set(GRIGDESK_QT_BUILD 22)
project(GrigDeskQt VERSION 0.3.${GRIGDESK_QT_BUILD} LANGUAGES C CXX)
set(client_name "GrigDesk")

find_package(Qt6 6.9 REQUIRED COMPONENTS Quick Concurrent)
find_package(Qt6Multimedia 6.9 QUIET)
option(GRIGDESK_KSYNTAX "Использовать установленный KF6 SyntaxHighlighting" ON)
if(GRIGDESK_KSYNTAX)
    find_package(KF6SyntaxHighlighting QUIET)
endif()
find_program(GO_EXECUTABLE go REQUIRED)
qt_standard_project_setup(REQUIRES 6.9)
include(terminal/Terminal.cmake)

set(core "${CMAKE_CURRENT_BINARY_DIR}/libgrigdesk_core.so")
set(go_env CGO_ENABLED=1)
set(go_link "-Wl,-soname,libgrigdesk_core.so")
if(ANDROID)
    if(NOT ANDROID_ABI STREQUAL "arm64-v8a")
        message(FATAL_ERROR "Прототип поддерживает Android arm64-v8a")
    endif()
    # Установка для разработки остаётся рядом с публичной. Выбор канала
    # не меняет имена Java-классов, которые вызывает мост Qt через JNI.
    set(GRIGDESK_QT_DISTRIBUTION "preview" CACHE STRING "Канал Android: preview, store или github")
    if(GRIGDESK_QT_DISTRIBUTION STREQUAL "preview")
        set(android_id local.grigdesk.qtpreview)
    elseif(GRIGDESK_QT_DISTRIBUTION MATCHES "^(store|github)$")
        if(NOT CMAKE_BUILD_TYPE STREQUAL "Release" OR NOT TARGET Qt6::Multimedia)
            message(FATAL_ERROR "Для публикации нужен Release с Qt Multimedia")
        endif()
        set(android_id com.grigdesk.app)
    else()
        message(FATAL_ERROR "Неизвестный канал Android")
    endif()
    string(APPEND go_link ",-z,max-page-size=16384")
    get_filename_component(llvm_bin "${CMAKE_C_COMPILER}" DIRECTORY)
    list(APPEND go_env GOOS=android GOARCH=arm64 "CC=${llvm_bin}/aarch64-linux-android30-clang")
elseif(NOT CMAKE_SYSTEM_NAME STREQUAL "Linux")
    message(FATAL_ERROR "Прототип поддерживает Linux и Android")
else()
    find_package(Qt6 REQUIRED COMPONENTS DBus)
endif()

# Go генерирует общую библиотеку и заголовок C ABI в каталоге сборки.
# Имя в DT_NEEDED не должно включать путь машины сборки.
file(GLOB_RECURSE go_sources CONFIGURE_DEPENDS core/*.go core/*.json)
list(APPEND go_sources
    ../shared/chat/media.go ../shared/chat/audioFormats.json ../shared/chat/videoFormats.json
    ../shared/chat/resultFormats.json)
if(NOT ANDROID)
    file(GLOB_RECURSE server_control CONFIGURE_DEPENDS
        ../utilities/ctl/desktop/*.go ../utilities/ctl/internal/*.go ../utilities/internal/*.go)
    list(APPEND go_sources ${server_control})
endif()
list(FILTER go_sources EXCLUDE REGEX "_test[.]go$|/internal/testserver/")
add_custom_command(
    OUTPUT "${core}" "${CMAKE_CURRENT_BINARY_DIR}/libgrigdesk_core.h"
    COMMAND ${CMAKE_COMMAND} -E env ${go_env} "${GO_EXECUTABLE}" build
        -trimpath -buildvcs=false -buildmode=c-shared
        "-ldflags=-s -w -extldflags=${go_link}"
        -o "${core}" ./core
    WORKING_DIRECTORY "${CMAKE_CURRENT_SOURCE_DIR}"
    DEPENDS ${go_sources} ../go.mod ../go.sum
    VERBATIM
)
add_custom_target(go_core DEPENDS "${core}")

set(catalogs ../shared/i18n/assets/locales)
file(GLOB_RECURSE qml_files RELATIVE "${CMAKE_CURRENT_SOURCE_DIR}" CONFIGURE_DEPENDS ui/*.qml)
list(APPEND qml_files ui/theme/qmldir ui/services/qmldir ui/modules/video/demo.jpg)

add_library(client_bridge STATIC
    bridge.cpp bridge.h film.cpp vault.cpp notifications.cpp feedReader.cpp feedReader.h
    chat/markdown.cpp chat/code.cpp chat/images.cpp chat/images.h
    video/recordings.cpp video/recordings.h
    ${terminal_sources}
    editor/sourceDocument.cpp editor/sourceDocument.h
    editor/doubleShift.h
    editor/diffLines.cpp editor/diffLines.h
    editor/highlight.cpp editor/highlight.h
    editor/languageClient.h editor/languageProtocol.cpp editor/languageProcess.cpp)
set_target_properties(client_bridge PROPERTIES POSITION_INDEPENDENT_CODE ON)
target_compile_definitions(client_bridge PUBLIC GRIGDESK_APP_NAME="${client_name}")
add_dependencies(client_bridge go_core)
target_include_directories(client_bridge PRIVATE "${CMAKE_CURRENT_BINARY_DIR}")
target_link_libraries(client_bridge PUBLIC Qt6::Quick Qt6::Concurrent "${core}" grigdesk_vterm)
if(TARGET Qt6::Multimedia)
    target_sources(client_bridge PRIVATE video/softwareVideo.h)
    target_link_libraries(client_bridge PRIVATE Qt6::Multimedia)
endif()
if(NOT ANDROID)
    target_link_libraries(client_bridge PRIVATE Qt6::DBus)
endif()
if(TARGET KF6::SyntaxHighlighting)
    target_link_libraries(client_bridge PRIVATE KF6::SyntaxHighlighting)
    target_compile_definitions(client_bridge PRIVATE GRIGDESK_KSYNTAX=1)
endif()

function(add_client name entry)
    qt_add_executable(${name} ${entry})
    add_dependencies(${name} go_core)
    target_compile_definitions(${name} PRIVATE GRIGDESK_CLIENT_VERSION="${PROJECT_VERSION}")
    target_include_directories(${name} PRIVATE "${CMAKE_CURRENT_BINARY_DIR}")
    target_link_libraries(${name} PRIVATE client_bridge)
    qt_add_resources(${name} terminal_license PREFIX "/licenses/libvterm"
        BASE "${libvterm_SOURCE_DIR}" FILES "${libvterm_SOURCE_DIR}/LICENSE")
    qt_add_resources(${name} client_assets PREFIX "/" FILES ${qml_files})
    qt_add_resources(${name} locales PREFIX "/languages" BASE "${catalogs}"
        FILES "${catalogs}/ru/qt.json" "${catalogs}/en/qt.json")
    qt_add_resources(${name} wordmark PREFIX "/splash" BASE "../docs/images/brand"
        FILES ../docs/images/brand/grigdesk-wordmark-light.svg
              ../docs/images/brand/grigdesk-wordmark-graphite.svg)
    if(NOT ANDROID)
        qt_add_resources(${name} splash PREFIX "/splash" BASE "../desktop/assets/splash"
            FILES ../desktop/assets/splash/background.png)
    endif()
    qt_add_resources(${name} brand PREFIX "/" BASE "brand" FILES brand/icon.png)
endfunction()

add_client(grigdesk-qt main.cpp)
if(ANDROID)
    find_package(Qt6 REQUIRED COMPONENTS CorePrivate)
    target_link_libraries(client_bridge PRIVATE Qt6::CorePrivate)
    if(GRIGDESK_QT_DISTRIBUTION STREQUAL "github")
        target_compile_definitions(client_bridge PRIVATE GRIGDESK_GITHUB_APK=1)
    endif()
    target_sources(client_bridge PRIVATE android/scanPairing.cpp)
    set(android_package "${CMAKE_CURRENT_BINARY_DIR}/package")
    if(NOT GRIGDESK_QT_DISTRIBUTION STREQUAL "preview")
        include(android/Notices.cmake)
    endif()
    configure_file(android/src/local/grigdesk/qtpreview/DeviceVault.java
        "${android_package}/src/local/grigdesk/qtpreview/DeviceVault.java" COPYONLY)
    configure_file(android/src/local/grigdesk/qtpreview/Notifications.java.in
        "${android_package}/src/local/grigdesk/qtpreview/Notifications.java" @ONLY)
    configure_file(android/src/local/grigdesk/qtpreview/PairScanner.java
        "${android_package}/src/local/grigdesk/qtpreview/PairScanner.java" COPYONLY)
    # Дополняем шаблон установленного Qt версией сканера из общего Android-набора.
    set(gradle_template "${QT6_INSTALL_PREFIX}/src/android/templates/build.gradle")
    set(mobile_lock "${CMAKE_CURRENT_SOURCE_DIR}/../mobile/toolchain.lock.json")
    set_property(DIRECTORY APPEND PROPERTY CMAKE_CONFIGURE_DEPENDS "${gradle_template}" "${mobile_lock}")
    file(READ "${mobile_lock}" mobile_versions)
    string(JSON zxing GET "${mobile_versions}" zxing)
    file(READ "${gradle_template}" gradle)
    string(APPEND gradle "\ndependencies {\n"
        "    implementation 'com.journeyapps:zxing-android-embedded:${zxing}'\n}\n")
    # После strip в NDK r27 у libavformat из Qt 6.10.2 один сегмент LOAD
    # теряет совпадение смещений по модулю 16 КБ. Пакуем готовый ELF как есть.
    string(APPEND gradle "android.packaging.jniLibs.keepDebugSymbols.add('**/libavformat.so')\n")
    file(CONFIGURE OUTPUT "${android_package}/build.gradle" CONTENT "${gradle}" @ONLY)
    configure_file(android/AndroidManifest.xml "${android_package}/AndroidManifest.xml" @ONLY)
    foreach(icon IN ITEMS
        drawable/ic_swift.xml
        drawable-nodpi/ic_sky.png
        mipmap-anydpi-v26/ic_launcher.xml)
        configure_file("android/res/${icon}" "${android_package}/res/${icon}" COPYONLY)
    endforeach()
    # До введения счётчика последний APK имел код 4. Новые коды идут с 5 по порядку.
    math(EXPR android_version_code "4 + ${GRIGDESK_QT_BUILD}")
    set_target_properties(grigdesk-qt PROPERTIES
        QT_ANDROID_PACKAGE_NAME "${android_id}"
        QT_ANDROID_VERSION_CODE "${android_version_code}"
        QT_ANDROID_VERSION_NAME "${PROJECT_VERSION}"
        QT_ANDROID_APP_NAME "${client_name}"
        QT_ANDROID_APP_ICON "@mipmap/ic_launcher"
        QT_ANDROID_PACKAGE_SOURCE_DIR "${android_package}"
        QT_ANDROID_MIN_SDK_VERSION 30
        QT_ANDROID_TARGET_SDK_VERSION 36
        QT_ANDROID_COMPILE_SDK_VERSION 36
        QT_ANDROID_EXTRA_LIBS "${core}"
        QT_QML_ROOT_PATH "${CMAKE_CURRENT_SOURCE_DIR}/ui"
    )
else()
    include(GNUInstallDirs)
    set_target_properties(grigdesk-qt PROPERTIES
        BUILD_RPATH_USE_ORIGIN TRUE
        INSTALL_RPATH "$ORIGIN/../${CMAKE_INSTALL_LIBDIR}"
    )
    # Установленный AppImage сохраняет имя и путь процесса, по которым maintenance
    # проверяет владельца окна. У отдельной сборки остаётся раскладка bin/ и lib/.
    if(DEFINED GRIGDESK_RELEASE_VERSION OR DEFINED GRIGDESK_RELEASE_ID)
        if(NOT GRIGDESK_RELEASE_VERSION MATCHES "^[0-9]+[.][0-9]+[.][0-9]+(-dev[.][0-9]+)?$"
           OR NOT GRIGDESK_RELEASE_ID MATCHES "^(release|dev)/[0-9.dev-]+/[0-9a-f]+$")
            message(FATAL_ERROR "Некорректная идентичность выпуска GrigDesk")
        endif()
        target_compile_definitions(grigdesk-qt PRIVATE
            GRIGDESK_RELEASE_VERSION="${GRIGDESK_RELEASE_VERSION}"
            GRIGDESK_RELEASE_ID="${GRIGDESK_RELEASE_ID}"
        )
        set_target_properties(grigdesk-qt PROPERTIES INSTALL_RPATH "$ORIGIN/${CMAKE_INSTALL_LIBDIR}")
    endif()
    install(TARGETS grigdesk-qt RUNTIME DESTINATION ${CMAKE_INSTALL_BINDIR})
    install(FILES "${core}" DESTINATION ${CMAKE_INSTALL_LIBDIR})
    qt_generate_deploy_qml_app_script(
        TARGET grigdesk-qt
        OUTPUT_SCRIPT deploy_client
        NO_TRANSLATIONS
        INCLUDE_PLUGINS qxcb qwayland qoffscreen
        EXCLUDE_PLUGIN_TYPES qmltooling
    )
    install(SCRIPT ${deploy_client})
    include(CTest)
    if(BUILD_TESTING)
        find_package(Qt6 REQUIRED COMPONENTS Test Network)
        add_test(NAME client_version COMMAND grigdesk-qt --version)
        set_tests_properties(client_version PROPERTIES PASS_REGULAR_EXPRESSION "^GrigDesk [0-9]")
        add_client(qt_smoke smoke.cpp)
        target_sources(qt_smoke PRIVATE windowTest.h)
        target_link_libraries(qt_smoke PRIVATE Qt6::Test Qt6::Network)
        add_client(qt_routes_test routesTest.cpp)
        target_sources(qt_routes_test PRIVATE windowTest.h)
        target_link_libraries(qt_routes_test PRIVATE Qt6::Test Qt6::Network)
        add_test(NAME routes COMMAND qt_routes_test)
        add_client(qt_relay_test relayTest.cpp)
        target_sources(qt_relay_test PRIVATE windowTest.h relayFixture.h)
        target_link_libraries(qt_relay_test PRIVATE Qt6::Test Qt6::Network)
        add_test(NAME relay COMMAND qt_relay_test)
        add_client(qt_chat_test chatTest.cpp)
        target_sources(qt_chat_test PRIVATE windowTest.h testPlayer.h testVideo.h)
        target_link_libraries(qt_chat_test PRIVATE Qt6::Test Qt6::Network)
        add_client(qt_editor_test editorTest.cpp)
        target_sources(qt_editor_test PRIVATE windowTest.h)
        target_link_libraries(qt_editor_test PRIVATE Qt6::Test)
        add_client(qt_docker_test dockerTest.cpp)
        target_sources(qt_docker_test PRIVATE windowTest.h)
        target_link_libraries(qt_docker_test PRIVATE Qt6::Test)
        add_client(qt_projects_test projectsTest.cpp)
        target_sources(qt_projects_test PRIVATE windowTest.h)
        target_link_libraries(qt_projects_test PRIVATE Qt6::Test)
        add_test(NAME projects COMMAND qt_projects_test)
        add_client(qt_video_test videoTest.cpp)
        target_sources(qt_video_test PRIVATE windowTest.h testVideo.h)
        target_link_libraries(qt_video_test PRIVATE Qt6::Test Qt6::Network)
        add_client(qt_showcase_test showcaseTest.cpp)
        target_sources(qt_showcase_test PRIVATE windowTest.h testPlayer.h)
        target_link_libraries(qt_showcase_test PRIVATE Qt6::Test Qt6::Network)
        add_test(NAME chats COMMAND qt_smoke)
        add_test(NAME chat_history COMMAND qt_chat_test)
        add_test(NAME docker COMMAND qt_docker_test)
        add_test(NAME editor COMMAND qt_editor_test)
        add_test(NAME video COMMAND qt_video_test)
        add_test(NAME showcase COMMAND qt_showcase_test)
        set_tests_properties(chats chat_history docker projects video showcase relay routes
            PROPERTIES RESOURCE_LOCK test_home)
        add_test(NAME state COMMAND Qt6::qmltestrunner -input "${CMAKE_CURRENT_SOURCE_DIR}/../tests/qt")
        set_tests_properties(client_version chats chat_history editor docker projects video showcase relay
            routes state
            PROPERTIES
            ENVIRONMENT "QT_QPA_PLATFORM=offscreen;QT_QUICK_BACKEND=software")
        # Даже при ошибке стенда клиент не должен обнаружить установку пользователя.
        set(fixture "${CMAKE_CURRENT_BINARY_DIR}/test-home")
        file(MAKE_DIRECTORY "${fixture}/runtime")
        file(CHMOD "${fixture}/runtime" PERMISSIONS OWNER_READ OWNER_WRITE OWNER_EXECUTE)
        set_property(TEST client_version chats chat_history docker projects video showcase relay routes
            APPEND PROPERTY ENVIRONMENT
            "HOME=${fixture}" "XDG_DATA_HOME=${fixture}/data" "XDG_CONFIG_HOME=${fixture}/config"
            "GRIGDESK_QT_TEST_ROOT=${fixture}" "XDG_RUNTIME_DIR=${fixture}/runtime"
            "GRIGDESK_WINDOW_KEY_PATH=${fixture}/runtime/key" "GRIGDESK_PORT=" "GRIGDESK_ENV_FILE=")
        set_property(TEST state APPEND PROPERTY ENVIRONMENT
            "XDG_CONFIG_HOME=${CMAKE_CURRENT_BINARY_DIR}/qmltest-config")
    endif()
endif()
