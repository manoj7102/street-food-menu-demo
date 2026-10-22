package com.kingvadapav.app;

final class PackagedPath {
    private PackagedPath() {}

    static String forRequestPath(String requestPath) {
        if (requestPath == null || requestPath.indexOf('\\') >= 0 || requestPath.indexOf('\0') >= 0) {
            return null;
        }
        if (requestPath.equals("/") || requestPath.equals("/admin") || requestPath.equals("/admin/")) {
            return "index.html";
        }
        if (requestPath.equals("/api") || requestPath.startsWith("/api/")) {
            return null;
        }

        String relativePath = requestPath.startsWith("/") ? requestPath.substring(1) : requestPath;
        if (relativePath.isEmpty() || containsUnsafeSegment(relativePath)) {
            return null;
        }
        if (isRootFile(relativePath) || relativePath.startsWith("assets/")) {
            return relativePath;
        }
        return null;
    }

    private static boolean isRootFile(String path) {
        switch (path) {
            case "index.html":
            case "login.html":
            case "addresses.html":
            case "android-print-bridge.js":
            case "manifest.webmanifest":
            case "menu.json":
            case "pwa-cache-policy.js":
            case "service-worker.js":
                return true;
            default:
                return false;
        }
    }

    private static boolean containsUnsafeSegment(String path) {
        for (String segment : path.split("/", -1)) {
            if (segment.isEmpty() || segment.equals(".") || segment.equals("..")) {
                return true;
            }
        }
        return false;
    }
}
