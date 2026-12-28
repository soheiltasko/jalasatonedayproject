# Whisper JNI entry points are resolved by name at runtime.
-keepclasseswithmembernames class com.meetingintel.ai.** { native <methods>; }
-keep class com.meetingintel.data.** { *; }   // Room entities + serialized DTOs
-keepclassmembers class com.meetingintel.net.** { <fields>; }
-dontwarn org.tensorflow.**
