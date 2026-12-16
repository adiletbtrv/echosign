import java.net.URI
import java.security.MessageDigest

plugins {
    alias(libs.plugins.android.application)
    alias(libs.plugins.kotlin.android)
    alias(libs.plugins.kotlin.compose)
    alias(libs.plugins.kotlin.serialization)
    alias(libs.plugins.ksp)
}

val apiBaseUrl: String = (project.findProperty("echosignApiBaseUrl") as String?)
    ?: System.getenv("ECHOSIGN_API_BASE_URL")
    ?: "http://10.0.2.2:3000/"

require(URI(apiBaseUrl).run {
    scheme in setOf("http", "https") && host != null && userInfo == null &&
        query == null && fragment == null && path.endsWith("/")
}) { "Set an HTTP(S) API base URL ending in /" }

val handLandmarkerUrl =
    "https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task"
val handLandmarkerSha256 = "fbc2a30080c3c557093b5ddfc334698132eb341044ccee322ccf8bcf3607cde1"
val handLandmarkerAssets = layout.buildDirectory.dir("generated/handLandmarker/assets")
val prepareHandLandmarker by tasks.registering {
    inputs.property("modelUrl", handLandmarkerUrl)
    inputs.property("modelSha256", handLandmarkerSha256)
    outputs.file(handLandmarkerAssets.map { it.file("hand_landmarker.task") })

    doLast {
        val model = URI(handLandmarkerUrl).toURL().openConnection().apply {
            connectTimeout = 15_000
            readTimeout = 30_000
        }.getInputStream().use { it.readBytes() }
        val sha256 = MessageDigest.getInstance("SHA-256").digest(model)
            .joinToString("") { "%02x".format(it) }
        check(sha256 == handLandmarkerSha256) { "Hand Landmarker model checksum mismatch" }
        val assetDirectory = handLandmarkerAssets.get().asFile
        assetDirectory.mkdirs()
        assetDirectory.resolve("hand_landmarker.task").writeBytes(model)
    }
}

android {
    namespace = "kg.echosign.mobile"
    compileSdk = 35

    defaultConfig {
        applicationId = "kg.echosign.mobile"
        minSdk = 26
        targetSdk = 35
        versionCode = 1
        versionName = "0.1.0"

        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
        // Keep the URL out of Kotlin constant inlining when switching between local and staging builds.
        buildConfigField("String", "API_BASE_URL", "String.valueOf(\"$apiBaseUrl\")")
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            proguardFiles(
                getDefaultProguardFile("proguard-android-optimize.txt"),
                "proguard-rules.pro"
            )
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    kotlinOptions {
        jvmTarget = "17"
    }

    buildFeatures {
        compose = true
        buildConfig = true
    }

    sourceSets["main"].assets.srcDir(handLandmarkerAssets)

    androidResources {
        noCompress += "task"
    }

    testOptions {
        unitTests {
            isIncludeAndroidResources = true
        }
    }

    lint {
        abortOnError = true
        disable += setOf("GradleDependency", "NewerVersionAvailable")
    }

    bundle {
        language {
            enableSplit = false
        }
    }
}

tasks.named("preBuild") {
    dependsOn(prepareHandLandmarker)
}

ksp {
    arg("room.schemaLocation", "$projectDir/schemas")
}

dependencies {
    implementation(libs.androidx.core.ktx)
    implementation(libs.androidx.lifecycle.runtime.ktx)
    implementation(libs.androidx.lifecycle.runtime.compose)
    implementation(libs.androidx.lifecycle.viewmodel.compose)
    implementation(libs.androidx.activity.compose)
    implementation(libs.kotlinx.coroutines.android)

    implementation(platform(libs.androidx.compose.bom))
    implementation(libs.androidx.compose.ui)
    implementation(libs.androidx.compose.ui.graphics)
    implementation(libs.androidx.compose.ui.tooling.preview)
    implementation(libs.androidx.compose.material3)
    implementation(libs.androidx.compose.material.icons.extended)
    implementation(libs.androidx.navigation.compose)

    implementation(libs.kotlinx.serialization.json)
    implementation(libs.okhttp)
    implementation(libs.retrofit)
    implementation(libs.retrofit.converter.kotlinx.serialization)

    implementation(libs.androidx.room.runtime)
    implementation(libs.androidx.room.ktx)
    ksp(libs.androidx.room.compiler)

    implementation(libs.androidx.camera.core)
    implementation(libs.androidx.camera.camera2)
    implementation(libs.androidx.camera.lifecycle)
    implementation(libs.androidx.camera.view)

    implementation(libs.mlkit.barcode.scanning)
    implementation(libs.mediapipe.tasks.vision)

    debugImplementation(libs.androidx.compose.ui.tooling)
    debugImplementation(libs.androidx.compose.ui.test.manifest)

    testImplementation(libs.junit)
    testImplementation(libs.kotlinx.coroutines.test)
    testImplementation(libs.okhttp.mockwebserver)
    testImplementation(libs.robolectric)
    testImplementation(libs.androidx.test.core)
    testImplementation(libs.androidx.test.ext.junit)
    testImplementation(libs.androidx.room.testing)
    testImplementation(platform(libs.androidx.compose.bom))
    testImplementation(libs.androidx.compose.ui.test.junit4)
}
