# Одна реализация VT для обеих платформ. Для сборки без сети CMake принимает
# FETCHCONTENT_SOURCE_DIR_LIBVTERM с уже распакованным исходным архивом.
include(FetchContent)
if(POLICY CMP0135)
    cmake_policy(SET CMP0135 NEW)
endif()
FetchContent_Declare(libvterm
    URL https://www.leonerd.org.uk/code/libvterm/libvterm-0.3.3.tar.gz
    URL_HASH SHA256=09156f43dd2128bd347cbeebe50d9a571d32c64e0cf18d211197946aff7226e0
    TLS_VERIFY TRUE
)
FetchContent_MakeAvailable(libvterm)
file(GLOB vt_sources CONFIGURE_DEPENDS "${libvterm_SOURCE_DIR}/src/*.c")
add_library(grigdesk_vterm STATIC ${vt_sources})
set_target_properties(grigdesk_vterm PROPERTIES POSITION_INDEPENDENT_CODE ON)
target_include_directories(grigdesk_vterm PUBLIC "${libvterm_SOURCE_DIR}/include")
set(terminal_sources
    terminal/terminalView.cpp terminal/terminalView.h
    terminal/terminalLink.cpp terminal/terminalLink.h
    terminal/terminalScreen.cpp terminal/terminalScreen.h
)
