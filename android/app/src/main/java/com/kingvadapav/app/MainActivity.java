package com.kingvadapav.app;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Insets;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.print.PrintAttributes;
import android.print.PrintDocumentAdapter;
import android.print.PrintManager;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.webkit.CookieManager;
import android.webkit.JsPromptResult;
import android.webkit.ServiceWorkerClient;
import android.webkit.ServiceWorkerController;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import org.json.JSONObject;

public final class MainActivity extends Activity {
    private static final int FILE_CHOOSER_REQUEST = 7102;

    private WebView webView;
    private ValueCallback<Uri[]> pendingFileChooser;
    private AndroidPrintRequest printRequest;
    private BackNavigationRequest backRequest;
    private boolean backRequestPending;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        PackagedAssetStore assetStore = new PackagedAssetStore(getAssets());
        PackagedWebViewClient webViewClient = new PackagedWebViewClient(BuildConfig.WEB_ORIGIN, assetStore);
        ServiceWorkerController serviceWorkers = ServiceWorkerController.getInstance();
        serviceWorkers.getServiceWorkerWebSettings().setAllowContentAccess(false);
        serviceWorkers.getServiceWorkerWebSettings().setAllowFileAccess(false);
        serviceWorkers.getServiceWorkerWebSettings().setBlockNetworkLoads(false);
        serviceWorkers.setServiceWorkerClient(new ServiceWorkerClient() {
            @Override
            public WebResourceResponse shouldInterceptRequest(WebResourceRequest request) {
                return webViewClient.intercept(request);
            }
        });

        setContentView(R.layout.activity_main);
        webView = findViewById(R.id.web_view);
        printRequest = new AndroidPrintRequest(new TrustedOrigin(BuildConfig.WEB_ORIGIN));
        backRequest = new BackNavigationRequest(new TrustedOrigin(BuildConfig.WEB_ORIGIN));
        applyAndroid15Insets(webView);
        configureWebView(webView);
        webView.setWebViewClient(webViewClient);
        webView.setWebChromeClient(createWebChromeClient());

        if (savedInstanceState == null || webView.restoreState(savedInstanceState) == null) {
            webView.loadUrl(BuildConfig.WEB_ORIGIN + "/");
        }
    }

    private String openPrintDialog(WebView printableView) {
        if (isFinishing() || isDestroyed()
            || !getPackageManager().hasSystemFeature(PackageManager.FEATURE_PRINTING)) {
            return "unsupported";
        }
        PrintManager printManager = (PrintManager) getSystemService(Context.PRINT_SERVICE);
        if (printManager == null) return "unsupported";

        String jobName = getString(R.string.print_job_name);
        return AndroidPrintRequest.launch(() -> {
            PrintDocumentAdapter document = printableView.createPrintDocumentAdapter(jobName);
            return printManager.print(jobName, document, new PrintAttributes.Builder().build());
        });
    }

    private void applyAndroid15Insets(WebView view) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.VANILLA_ICE_CREAM) {
            return;
        }
        view.setOnApplyWindowInsetsListener((target, windowInsets) -> {
            Insets safeArea = windowInsets.getInsets(
                WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout()
            );
            target.setPadding(safeArea.left, safeArea.top, safeArea.right, safeArea.bottom);
            return windowInsets;
        });
        view.requestApplyInsets();

        WindowInsetsController controller = getWindow().getInsetsController();
        if (controller != null) {
            int lightBars = WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS
                | WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS;
            controller.setSystemBarsAppearance(lightBars, lightBars);
        }
    }

    private static void configureWebView(WebView view) {
        WebSettings settings = view.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setAllowContentAccess(false);
        settings.setAllowFileAccess(false);
        settings.setJavaScriptCanOpenWindowsAutomatically(false);
        settings.setSupportMultipleWindows(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        settings.setMediaPlaybackRequiresUserGesture(true);
        settings.setCacheMode(WebSettings.LOAD_DEFAULT);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            settings.setSafeBrowsingEnabled(true);
        }

        CookieManager cookies = CookieManager.getInstance();
        cookies.setAcceptCookie(true);
        cookies.setAcceptThirdPartyCookies(view, false);
        WebView.setWebContentsDebuggingEnabled(false);
    }

    private WebChromeClient createWebChromeClient() {
        return new WebChromeClient() {
            @Override
            public boolean onJsPrompt(
                WebView view,
                String url,
                String message,
                String defaultValue,
                JsPromptResult result
            ) {
                AndroidPrintRequest.Decision decision = printRequest.evaluate(url, message);
                if (decision == AndroidPrintRequest.Decision.NOT_HANDLED) {
                    return super.onJsPrompt(view, url, message, defaultValue, result);
                }

                result.confirm(decision == AndroidPrintRequest.Decision.PRINT
                    ? openPrintDialog(view) : "unsupported");
                return true;
            }

            @Override
            public boolean onShowFileChooser(
                WebView view,
                ValueCallback<Uri[]> filePathCallback,
                FileChooserParams fileChooserParams
            ) {
                if (pendingFileChooser != null) {
                    pendingFileChooser.onReceiveValue(null);
                }
                pendingFileChooser = filePathCallback;

                Intent picker = new Intent(Intent.ACTION_OPEN_DOCUMENT)
                    .addCategory(Intent.CATEGORY_OPENABLE)
                    .setType("image/*")
                    .putExtra(Intent.EXTRA_MIME_TYPES, new String[] { "image/jpeg", "image/png", "image/webp" });
                try {
                    startActivityForResult(picker, FILE_CHOOSER_REQUEST);
                    return true;
                } catch (ActivityNotFoundException unavailable) {
                    pendingFileChooser = null;
                    filePathCallback.onReceiveValue(null);
                    return false;
                }
            }
        };
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        if (requestCode != FILE_CHOOSER_REQUEST) {
            super.onActivityResult(requestCode, resultCode, data);
            return;
        }
        ValueCallback<Uri[]> callback = pendingFileChooser;
        pendingFileChooser = null;
        if (callback != null) {
            callback.onReceiveValue(WebChromeClient.FileChooserParams.parseResult(resultCode, data));
        }
    }

    @Override
    protected void onSaveInstanceState(Bundle outState) {
        webView.saveState(outState);
        super.onSaveInstanceState(outState);
    }

    @Override
    public void onBackPressed() {
        if (webView != null && backRequest.shouldAskPage(webView.getUrl())) {
            if (backRequestPending) return;
            backRequestPending = true;
            final String requestedUrl = webView.getUrl();
            webView.evaluateJavascript(BackNavigationRequest.script(JSONObject.quote(BuildConfig.WEB_ORIGIN)), result -> {
                backRequestPending = false;
                if (isFinishing() || isDestroyed() || webView == null) return;
                if (requestedUrl.equals(webView.getUrl())
                    && backRequest.shouldUseNativeBack(webView.getUrl(), result)) {
                    useNativeBack();
                }
            });
            return;
        }
        useNativeBack();
    }

    private void useNativeBack() {
        if (webView != null && webView.canGoBack()) {
            webView.goBack();
        } else {
            super.onBackPressed();
        }
    }

    @Override
    protected void onDestroy() {
        if (pendingFileChooser != null) {
            pendingFileChooser.onReceiveValue(null);
            pendingFileChooser = null;
        }
        if (webView != null) {
            webView.stopLoading();
            webView.setWebChromeClient(null);
            webView.setWebViewClient(null);
            webView.destroy();
        }
        super.onDestroy();
    }
}
