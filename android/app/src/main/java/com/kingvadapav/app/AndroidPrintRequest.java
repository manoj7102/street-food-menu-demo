package com.kingvadapav.app;

import java.util.function.Supplier;

final class AndroidPrintRequest {
    private static final String MESSAGE = "__KING_VADAPAV_ANDROID_PRINT_V1__";

    private final TrustedOrigin trustedOrigin;

    AndroidPrintRequest(TrustedOrigin trustedOrigin) {
        this.trustedOrigin = trustedOrigin;
    }

    Decision evaluate(String sourceUrl, String message) {
        if (!MESSAGE.equals(message)) return Decision.NOT_HANDLED;
        return trustedOrigin.allows(sourceUrl) ? Decision.PRINT : Decision.IGNORE;
    }

    static String launch(Supplier<?> createPrintJob) {
        try {
            return createPrintJob.get() != null ? "printed" : "failed";
        } catch (RuntimeException unavailable) {
            return "failed";
        }
    }

    enum Decision {
        NOT_HANDLED,
        IGNORE,
        PRINT
    }
}
