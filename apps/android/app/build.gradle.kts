plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
    id("org.jetbrains.kotlin.plugin.serialization")
    id("org.jetbrains.kotlin.plugin.compose")
    id("com.google.devtools.ksp")
}

android {
    namespace = "com.meetingintel"
    compileSdk = 35

    defaultConfig {
        applicationId = "com.meetingintel"
        // 26 keeps foreground-service types usable; 29 is required for
        // AudioPlaybackCapture (system audio) and is gated at runtime.
        minSdk = 26
        targetSdk = 35
        versionCode = 1
        versionName = "0.1.0"
        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
        resourceConfigurations += listOf("fa", "en")
        ndk {
            // whisper.cpp is dropped in via src/main/jniLibs (docs/BUILD-ANDROID.md);
            // keep the ABIs we actually ship so the APK does not balloon.
            abiFilters += listOf("arm64-v8a", "armeabi-v7a")
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro")
        }
        debug {
            isMinifyEnabled = false
        }
    }

    // The native STT bridge is opt-in: CI builds the pure-Kotlin app (unit tests + APK)
    // without needing an NDK, and `WhisperNative.available()` returns false so local STT
    // reports "engine unavailable" instead of crashing (docs/BUILD-ANDROID.md §4).
    // Enable locally with:  MI_ANDROID_NATIVE=1 ./gradlew :app:assembleDebug
    if (providers.environmentVariable("MI_ANDROID_NATIVE").orNull == "1") {
        externalNativeBuild {
            cmake {
                // AGP's CmakeOptions property is `path`, not `file` - assigning `file = ...`
                // does not compile ("Function invocation 'file(...)' expected").
                path = file("src/main/cpp/CMakeLists.txt")
            }
        }
    }

    buildFeatures {
        compose = true
        buildConfig = true
    }

    // No composeOptions.kotlinCompilerExtensionVersion: the Compose compiler version is now
    // driven by the Kotlin plugin (org.jetbrains.kotlin.plugin.compose above).


    packaging {
        resources.excludes += "/META-INF/{AL2.0,LGPL2.1}"
    }

    testOptions {
        unitTests {
            isIncludeAndroidResources = true
            all { it.useJUnit() }
        }
    }

    lint {
        // A missing translation must fail the build, not silently ship English-only UI.
        error += setOf("MissingTranslation", "StringFormatMatches")
        warningsAsErrors = false
        abortOnError = true
    }
}

kotlin {
    jvmToolchain(17)
}

dependencies {
    implementation("androidx.core:core-ktx:1.13.1")
    implementation("androidx.appcompat:appcompat:1.7.0")
    implementation("androidx.lifecycle:lifecycle-service:2.8.4")
    implementation("androidx.work:work-runtime-ktx:2.9.1")          // queue drain / retry
    implementation("androidx.room:room-runtime:2.6.1")
    implementation("androidx.room:room-ktx:2.6.1")
    ksp("androidx.room:room-compiler:2.6.1")
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.8.1")
    implementation("org.jetbrains.kotlinx:kotlinx-serialization-json:1.7.1")
    implementation("com.squareup.okhttp3:okhttp:4.12.0")
    testImplementation("com.squareup.okhttp3:mockwebserver:4.12.0")
    implementation("androidx.activity:activity-compose:1.9.1")
    implementation(platform("androidx.compose:compose-bom:2024.09.00"))
    implementation("androidx.compose.material3:material3")
    debugImplementation("androidx.compose.ui:ui-tooling")

    testImplementation("junit:junit:4.13.2")
    testImplementation("org.robolectric:robolectric:4.12.2")
    testImplementation("androidx.room:room-testing:2.6.1")
    testImplementation("org.jetbrains.kotlinx:kotlinx-coroutines-test:1.8.1")
    androidTestImplementation("androidx.test.ext:junit:1.2.1")
}
