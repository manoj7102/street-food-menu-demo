package com.kingvadapav.app;

final class BackNavigationRequest {
    static String script(String quotedOrigin) {
        return "(function (origin) {"
            + "if (window.location.origin !== new URL(origin).origin) return true;"
            + "try { return typeof window.__kingVadapavHandleBack === 'function'"
            + " ? window.__kingVadapavHandleBack() !== false : false; }"
            + "catch (error) { return true; }"
            + "})(" + quotedOrigin + ")";
    }

    private final TrustedOrigin trustedOrigin;

    BackNavigationRequest(TrustedOrigin trustedOrigin) {
        this.trustedOrigin = trustedOrigin;
    }

    boolean shouldAskPage(String url) {
        return trustedOrigin.allows(url);
    }

    boolean shouldUseNativeBack(String currentUrl, String javascriptResult) {
        return trustedOrigin.allows(currentUrl) && "false".equals(javascriptResult);
    }
}
