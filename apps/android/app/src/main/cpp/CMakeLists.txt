# whisper.cpp bridge (docs/BUILD-ANDROID.md).
#
# Clone the engine next to this file before building:
#   git clone --depth 1 https://github.com/ggerganov/whisper.cpp apps/android/app/src/main/cpp/whisper
# If it is absent we still build a stub .so so `assembleDebug` succeeds and the app
# reports "local STT unavailable" rather than crashing at JNI lookup time.
cmake_minimum_required(VERSION 3.22.1)
project(meetingintel_whisper CXX)

set(WHISPER_DIR ${CMAKE_CURRENT_LIST_DIR}/whisper)

add_library(meetingintel_whisper SHARED whisper_bridge.cpp)
target_compile_features(meetingintel_whisper PRIVATE cxx_std_17)
target_link_libraries(meetingintel_whisper PRIVATE log android)

if(EXISTS ${WHISPER_DIR}/whisper.cpp)
  message(STATUS "whisper.cpp found: building local STT engine")
  target_sources(meetingintel_whisper PRIVATE ${WHISPER_DIR}/whisper.cpp)
  if(EXISTS ${WHISPER_DIR}/ggml/src/ggml.c)
    enable_language(C)
    file(GLOB GGML_SRC ${WHISPER_DIR}/ggml/src/ggml*.c)
    target_sources(meetingintel_whisper PRIVATE ${GGML_SRC})
    target_include_directories(meetingintel_whisper PRIVATE ${WHISPER_DIR}/ggml/include)
  endif()
  target_include_directories(meetingintel_whisper PRIVATE ${WHISPER_DIR})
  target_compile_definitions(meetingintel_whisper PRIVATE MI_HAS_WHISPER=1)
else()
  message(WARNING "whisper.cpp missing - building stub, local STT disabled")
  target_compile_definitions(meetingintel_whisper PRIVATE MI_HAS_WHISPER=0)
endif()
