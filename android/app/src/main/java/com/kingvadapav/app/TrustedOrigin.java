package com.kingvadapav.app;

import java.net.URI;
import java.net.URISyntaxException;

final class TrustedOrigin {
    private final URI origin;

    TrustedOrigin(String origin) {
        try {
            this.origin = new URI(origin);
        } catch (URISyntaxException invalidOrigin) {
            throw new IllegalArgumentException("Invalid trusted origin", invalidOrigin);
        }
    }

    boolean allows(String candidateUrl) {
        if (candidateUrl == null) return false;
        try {
            URI candidate = new URI(candidateUrl);
            return equalIgnoreCase(origin.getScheme(), candidate.getScheme())
                && equalIgnoreCase(origin.getHost(), candidate.getHost())
                && effectivePort(origin) == effectivePort(candidate);
        } catch (URISyntaxException invalidUrl) {
            return false;
        }
    }

    private static boolean equalIgnoreCase(String left, String right) {
        return left != null && right != null && left.equalsIgnoreCase(right);
    }

    private static int effectivePort(URI uri) {
        if (uri.getPort() != -1) return uri.getPort();
        if ("https".equalsIgnoreCase(uri.getScheme())) return 443;
        if ("http".equalsIgnoreCase(uri.getScheme())) return 80;
        return -1;
    }
}
