package com.kingvadapav.app;

import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.net.Uri;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebView;
import android.webkit.WebViewClient;

final class PackagedWebViewClient extends WebViewClient {
    private final Uri webOrigin;
    private final PackagedAssetStore assetStore;

    PackagedWebViewClient(String webOrigin, PackagedAssetStore assetStore) {
        this.webOrigin = Uri.parse(webOrigin);
        this.assetStore = assetStore;
    }

    WebResourceResponse intercept(WebResourceRequest request) {
        if (!request.getMethod().equalsIgnoreCase("GET") || !isAppOrigin(request.getUrl())) {
            return null;
        }
        return assetStore.open(request.getUrl().getPath());
    }

    @Override
    public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
        return intercept(request);
    }

    @Override
    public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
        Uri url = request.getUrl();
        if (isAppOrigin(url)) {
            return false;
        }

        String scheme = url.getScheme();
        if (scheme == null) {
            return true;
        }
        if (scheme.equalsIgnoreCase("http")
            || scheme.equalsIgnoreCase("https")
            || scheme.equalsIgnoreCase("mailto")
            || scheme.equalsIgnoreCase("tel")) {
            try {
                view.getContext().startActivity(new Intent(Intent.ACTION_VIEW, url));
            } catch (ActivityNotFoundException ignored) {
                // Treat an unsupported external link as handled so it cannot replace the app shell.
            }
        }
        return true;
    }

    private boolean isAppOrigin(Uri url) {
        return equalIgnoreCase(webOrigin.getScheme(), url.getScheme())
            && equalIgnoreCase(webOrigin.getHost(), url.getHost())
            && effectivePort(webOrigin) == effectivePort(url);
    }

    private static boolean equalIgnoreCase(String left, String right) {
        return left != null && right != null && left.equalsIgnoreCase(right);
    }

    private static int effectivePort(Uri uri) {
        if (uri.getPort() != -1) return uri.getPort();
        if ("https".equalsIgnoreCase(uri.getScheme())) return 443;
        if ("http".equalsIgnoreCase(uri.getScheme())) return 80;
        return -1;
    }
}
