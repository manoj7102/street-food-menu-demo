# King Vadapav for Android

This directory is a native Android project for the existing responsive web app. It uses the platform `WebView` directly, so the installed app has no Capacitor or AndroidX runtime dependency.

The APK packages the complete Vite build. Requests for HTML, JavaScript, CSS, the fallback menu, and project images are served from those packaged assets. Requests below `/api/*` continue to the HTTPS production service. The WebView uses the production origin for both kinds of request, which preserves the existing secure cookies, same-origin write checks, and server-sent events without changing the React app. Android uses a network-first service-worker policy because the native asset handler is available offline; this also lets an APK update replace stable image paths instead of reusing an older service-worker cache.

The synchronized Android HTML loads a small Android-only print shim. Existing `window.print()` calls open the system print UI through `WebView.createPrintDocumentAdapter`; the browser build and its print behavior stay unchanged. A `WebChromeClient` handles the shim's private prompt only when it comes from the configured production origin, so no Java object is exposed to web frames.

The default production origin is:

```text
https://king-vadapav.onrender.com
```

Change it for a build with the Gradle property instead of editing Java:

```sh
gradle -p android :app:assembleDebug \
  -PKING_VADAPAV_WEB_ORIGIN=https://menu.example.com
```

Only an HTTPS origin is accepted. Its value must match the backend's `PUBLIC_ORIGIN` or `RENDER_EXTERNAL_URL` so authenticated writes are accepted.

## Build locally

Requirements:

- Node.js 22 and npm
- JDK 17
- Android SDK Platform 35 and Build Tools 35.0.0
- Gradle 8.9, or Android Studio configured to use that Gradle version

From the repository root:

```sh
npm ci
gradle --no-daemon -p android :app:testDebugUnitTest :app:assembleDebug
```

The Android build runs the Vite production build and copies `frontend/dist` into the APK automatically. To refresh the generated Android assets without compiling Android, run:

```sh
npm run android:sync
```

Generated web assets and Android build outputs are ignored by Git. A successful debug build writes:

```text
android/app/build/outputs/apk/debug/app-debug.apk
```

You can also open the `android` directory in Android Studio, select JDK 17, install SDK 35, and run the `app` configuration. Make sure `node` and `npm` are available on Android Studio's process path because `preBuild` refreshes the packaged frontend.

## CI artifact

The `Build Android debug APK` GitHub Actions workflow sets up JDK 17, Gradle 8.9, and Android API 35. Run it manually with **workflow_dispatch**, or let it run for relevant pushes and pull requests, then download the `king-vadapav-debug-apk` artifact.

This project contains Android source and a reproducible debug-APK workflow. A release-signed Play Store artifact is intentionally not committed because release signing requires a private keystore.

## Offline behavior

The menu shell and the bundled fallback catalogue work on the first launch without a connection. When online, live menu, login, addresses, ordering, admin actions, and order events use the Render API. Network-dependent actions show the existing web-app error behavior while offline; they are not queued for later submission.
