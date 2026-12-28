// Android client: foreground capture service + AudioPlaybackCapture + Room store.
// The version catalog is inline here so the project builds without a libs.versions.toml
// (AGP 8.5 / Kotlin 2.0 / compileSdk 35).
pluginManagement {
    repositories {
        google()
        mavenCentral()
        gradlePluginPortal()
    }
}

dependencyResolutionManagement {
    repositoriesMode.set(RepositoriesMode.FAIL_ON_PROJECT_REPOS)
    repositories {
        google()
        mavenCentral()
    }
}

rootProject.name = "meeting-intel-android"
include(":app")
