// JNI bridge to whisper.cpp for com.meetingintel.stt.WhisperNative.
//
// When third_party whisper sources are absent the library still compiles and every
// entry point reports "unavailable" — the app then keeps audio queued for the local
// companion instead of pretending transcription happened (Section 16).
//
// Result encoding: newline-separated rows of "start_ms\tend_ms\tconfidence\ttext".
// A single UTF-8 string keeps this bridge free of object-array marshalling.
#include <jni.h>
#include <string>
#include <vector>
#include <android/log.h>

#define MI_TAG "MeetingIntelSTT"
#if MI_HAS_WHISPER
#include "whisper.h"
#endif

static const char* kClass = "com/meetingintel/stt/WhisperNative";

extern "C" {

JNIEXPORT jboolean JNICALL Java_com_meetingintel_stt_WhisperNative_nativeAvailable(JNIEnv*, jclass) {
#if MI_HAS_WHISPER
  return JNI_TRUE;
#else
  return JNI_FALSE;
#endif
}

JNIEXPORT jlong JNICALL Java_com_meetingintel_stt_WhisperNative_nativeLoad(JNIEnv* env, jclass, jstring model_path, jint threads) {
#if MI_HAS_WHISPER
  const char* path = env->GetStringUTFChars(model_path, nullptr);
  whisper_context_params params = whisper_context_default_params();
  params.use_gpu = false; // keep the NPU/GPU path opt-in, it changes RAM headroom
  whisper_context* ctx = whisper_init_from_file_with_params(path, params);
  env->ReleaseStringUTFChars(model_path, path);
  if (ctx == nullptr) {
    __android_log_print(ANDROID_LOG_ERROR, MI_TAG, "model load failed");
    return 0;
  }
  (void)threads; // whisper selects threads per context; retained for API stability
  return reinterpret_cast<jlong>(ctx);
#else
  (void)env; (void)model_path; (void)threads;
  return 0;
#endif
}

JNIEXPORT jstring JNICALL Java_com_meetingintel_stt_WhisperNative_nativeTranscribe(
    JNIEnv* env, jclass, jlong handle, jshortArray pcm, jstring language) {
#if MI_HAS_WHISPER
  auto* ctx = reinterpret_cast<whisper_context*>(handle);
  if (ctx == nullptr) return env->NewStringUTF("");

  const jsize frames = env->GetArrayLength(pcm);
  jshort* samples = env->GetShortArrayElements(pcm, nullptr);
  std::vector<float> floats(frames);
  for (jsize i = 0; i < frames; ++i) {
    floats[i] = static_cast<float>(samples[i]) / 32768.0f;
  }
  env->ReleaseShortArrayElements(pcm, samples, JNI_ABORT);

  const char* lang = env->GetStringUTFChars(language, nullptr);
  whisper_full_params params = whisper_full_default_params(WHISPER_SAMPLING_GREEDY);
  params.print_realtime = false;
  params.print_progress = false;
  params.print_timestamps = false;
  params.print_special = false;
  params.translate = false;
  params.language = lang;
  params.n_threads = 4;
  const int rc = whisper_full(ctx, params, floats.data(), static_cast<int>(floats.size()));
  env->ReleaseStringUTFChars(language, lang);
  if (rc != 0) {
    __android_log_print(ANDROID_LOG_ERROR, MI_TAG, "whisper_full failed: %d", rc);
    return env->NewStringUTF("");
  }

  std::string out;
  const int count = whisper_full_n_segments(ctx);
  for (int i = 0; i < count; ++i) {
    const int64_t start = whisper_full_get_segment_t0(i) * 10; // whisper units are 10 ms
    const int64_t end = whisper_full_get_segment_t1(i) * 10;
    const char* text = whisper_full_get_segment_text(i);
    // No per-token confidence in this API: 0.0 keeps every local segment flagged for
    // review rather than inventing a score.
    out += std::to_string(start) + "\t" + std::to_string(end) + "\t0.0\t" + (text ? text : "") + "\n";
  }
  return env->NewStringUTF(out.c_str());
#else
  (void)env; (void)handle; (void)pcm; (void)language;
  return env->NewStringUTF("");
#endif
}

JNIEXPORT void JNICALL Java_com_meetingintel_stt_WhisperNative_nativeRelease(JNIEnv*, jclass, jlong handle) {
#if MI_HAS_WHISPER
  auto* ctx = reinterpret_cast<whisper_context*>(handle);
  if (ctx != nullptr) whisper_free(ctx);
#else
  (void)handle;
#endif
}
}
