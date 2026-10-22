package com.kingvadapav.app;

import android.content.res.AssetManager;
import android.webkit.WebResourceResponse;

import java.io.IOException;
import java.io.InputStream;
import java.util.HashMap;
import java.util.Locale;
import java.util.Map;

final class PackagedAssetStore {
    private static final String ASSET_ROOT = "www/";
    private static final String CONTENT_SECURITY_POLICY =
        "default-src 'self'; base-uri 'self'; connect-src 'self'; font-src 'self' data:; "
            + "form-action 'self'; frame-ancestors 'none'; img-src 'self' blob: data: https:; "
            + "object-src 'none'; script-src 'self'; style-src 'self'";

    private final AssetManager assetManager;

    PackagedAssetStore(AssetManager assetManager) {
        this.assetManager = assetManager;
    }

    WebResourceResponse open(String requestPath) {
        String packagedPath = PackagedPath.forRequestPath(requestPath);
        if (packagedPath == null) {
            return null;
        }

        try {
            InputStream data = assetManager.open(ASSET_ROOT + packagedPath, AssetManager.ACCESS_STREAMING);
            String mimeType = mimeTypeFor(packagedPath);
            Map<String, String> headers = new HashMap<>();
            headers.put("Cache-Control", packagedPath.startsWith("assets/")
                ? "public, max-age=31536000, immutable"
                : "no-cache");
            headers.put("Content-Security-Policy", CONTENT_SECURITY_POLICY);
            headers.put("Referrer-Policy", "strict-origin-when-cross-origin");
            headers.put("Service-Worker-Allowed", "/");
            headers.put("X-Content-Type-Options", "nosniff");
            return new WebResourceResponse(
                mimeType,
                textEncodingFor(mimeType),
                200,
                "OK",
                headers,
                data
            );
        } catch (IOException missingAsset) {
            return null;
        }
    }

    private static String mimeTypeFor(String path) {
        String lowerPath = path.toLowerCase(Locale.ROOT);
        if (lowerPath.endsWith(".css")) return "text/css";
        if (lowerPath.endsWith(".gif")) return "image/gif";
        if (lowerPath.endsWith(".html")) return "text/html";
        if (lowerPath.endsWith(".jpeg") || lowerPath.endsWith(".jpg")) return "image/jpeg";
        if (lowerPath.endsWith(".js") || lowerPath.endsWith(".mjs")) return "text/javascript";
        if (lowerPath.endsWith(".json")) return "application/json";
        if (lowerPath.endsWith(".png")) return "image/png";
        if (lowerPath.endsWith(".svg")) return "image/svg+xml";
        if (lowerPath.endsWith(".webmanifest")) return "application/manifest+json";
        if (lowerPath.endsWith(".webp")) return "image/webp";
        if (lowerPath.endsWith(".woff")) return "font/woff";
        if (lowerPath.endsWith(".woff2")) return "font/woff2";
        return "application/octet-stream";
    }

    private static String textEncodingFor(String mimeType) {
        return mimeType.startsWith("text/")
            || mimeType.equals("application/json")
            || mimeType.equals("application/manifest+json")
            || mimeType.equals("image/svg+xml")
            ? "UTF-8"
            : null;
    }
}
