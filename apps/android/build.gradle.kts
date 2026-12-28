buildscript {
    repositories {
        google()
        mavenCentral()
    }
    dependencies {
        classpath("com.android.tools.build:gradle:8.5.2")
        classpath("org.jetbrains.kotlin:kotlin-gradle-plugin:2.0.20")
        classpath("org.jetbrains.kotlin:kotlin-serialization:2.0.20")
        // Kotlin 2.0 moved the Compose compiler out of AGP: without this plugin the build
        // fails configuration ("Starting in Kotlin 2.0, the Compose Compiler Gradle plugin is
        // required when compose is enabled" - CI run 52374288306).
        classpath("org.jetbrains.kotlin:compose-compiler-plugin-gradle-plugin:2.0.20")
        classpath("com.google.devtools.ksp:com.google.devtools.ksp.gradle.plugin:2.0.20-1.0.25")
    }
}

allprojects {
    // No publishing here: the APK/AAB stays local and artefacts are never uploaded
    // automatically (AI-Meeting-Master-Plan.md Section 16).
    configurations.all {
        resolutionStrategy.dependencySubstitution {
            // Room/kotlinx versions are pinned in app/build.gradle.kts.
        }
    }
}
