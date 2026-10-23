# King Vadapav for Android

This directory is a native Android project for the existing responsive web app. It uses the platform `WebView` directly, so the installed app has no Capacitor or AndroidX runtime dependency.

The APK packages the complete Vite build. Requests for HTML, JavaScript, CSS, the fallback menu, and project images are served from those packaged assets. Requests below `/api/*` continue to the HTTPS production service. The WebView uses the production origin for both kinds of request, which preserves the existing secure cookies, same-origin write checks, and server-sent events without changing the React app. Android uses a network-first service-worker policy because the native asset handler is available offline; this also lets an APK update replace stable image paths instead of reusing an older service-worker cache.

The synchronized Android HTML loads a small Android-only print shim. Existing `window.print()` calls open the system print UI through `WebView.createPrintDocumentAdapter`. If printing is unsupported or fails to launch, the shim throws an error for the page to display. A `WebChromeClient` accepts the private print prompt only from the configured production origin, so no Java object is exposed to web frames. WebView remote debugging is disabled in every build, including the downloadable debug APK.

Native Back first calls the trusted page's `window.__kingVadapavHandleBack()` function. The page can close an open panel or return to its previous view; native history navigation or activity exit happens only if the handler returns `false` (or the page has no handler). Untrusted pages never receive this native callback.

The default production origin is:

```text
https://king-vadapav.onrender.com
```

Change it for a build with the Gradle property instead of editing Java:

```sh
gradle -p android :app:assembleDebug \
  -PKING_VADAPAV_WEB_ORIGIN=https://menu.example.com
```

Only an HTTPS origin is accepted. Its value must match the backend's `PUBLIC_ORIGIN` and `CANONICAL_ORIGIN` so authenticated writes are accepted. The retained legacy Render service rejects app API requests; build against the canonical service.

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

## Signed APK for direct distribution

The separate **Build signed Android release APK** workflow (`.github/workflows/android-release.yml`) runs only through **Run workflow**. Before running it, create these exact GitHub repository Actions secrets under **Settings → Secrets and variables → Actions**:

| Secret | Value |
| --- | --- |
| `KING_VADAPAV_ANDROID_KEYSTORE_BASE64` | Base64 encoding of your private release keystore file |
| `KING_VADAPAV_ANDROID_KEYSTORE_PASSWORD` | Keystore password |
| `KING_VADAPAV_ANDROID_KEY_ALIAS` | Signing key alias in the keystore |
| `KING_VADAPAV_ANDROID_KEY_PASSWORD` | Password for that key |

Create and back up the private release keystore securely outside this repository. See [Android's signing guide](https://developer.android.com/studio/publish/app-signing). On macOS, encode an existing key with `base64 -i /secure/path/release.jks | tr -d '\n'` and put the result directly into the encrypted secret. Base64 is an encoding, not encryption. Never commit the key, its encoded contents, or any password. Keep the same key for future updates and increment `versionCode` before distributing a new version.

The workflow fails when a secret is absent, decodes the key into a private temporary runner file, runs release unit tests, builds `app-release.apk`, and verifies its signature with `apksigner`. A shell trap and an `always()` cleanup step remove the temporary keystore. Only the APK is uploaded as `king-vadapav-signed-release-apk`; signing material is not cached or included in the artifact. Download that artifact after a successful manual run.

For a local signed build, supply `KING_VADAPAV_ANDROID_KEYSTORE_PATH` (an absolute file path) and the same three password/alias environment variables, then run `gradle --no-daemon --no-configuration-cache -p android :app:testReleaseUnitTest :app:assembleRelease`. Gradle rejects release packaging without all signing variables. Debug builds require none of these secrets.

This is a signing configuration and workflow template. No release-signed APK is established until the secrets are configured and a successful workflow run produces and verifies the artifact. Play Store publishing and Play App Signing enrollment are separate steps. A release APK cannot update an installed debug APK signed with a different certificate; uninstalling the debug app clears its local data.

## Offline behavior

The menu shell and the bundled fallback catalogue work on the first launch without a connection. When online, live menu, login, addresses, ordering, admin actions, and order events use the Render API. Network-dependent actions show the existing web-app error behavior while offline; they are not queued for later submission.
