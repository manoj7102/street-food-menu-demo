package com.kingvadapav.app;

import static org.junit.Assert.assertEquals;

import org.junit.Test;

public final class AndroidPrintRequestTest {
    private final AndroidPrintRequest request = new AndroidPrintRequest(
        new TrustedOrigin("https://king-vadapav.onrender.com")
    );

    @Test
    public void acceptsThePrivatePrintMessageFromTheConfiguredOrigin() {
        assertEquals(
            AndroidPrintRequest.Decision.PRINT,
            request.evaluate(
                "https://king-vadapav.onrender.com/index.html?receipt=1",
                "__KING_VADAPAV_ANDROID_PRINT_V1__"
            )
        );
    }

    @Test
    public void consumesButIgnoresThePrivateMessageFromOtherOrigins() {
        assertEquals(
            AndroidPrintRequest.Decision.IGNORE,
            request.evaluate("https://attacker.example/", "__KING_VADAPAV_ANDROID_PRINT_V1__")
        );
    }

    @Test
    public void leavesNormalWebPromptsUntouched() {
        assertEquals(
            AndroidPrintRequest.Decision.NOT_HANDLED,
            request.evaluate("https://king-vadapav.onrender.com/", "Enter your name")
        );
    }

    @Test
    public void nullPrintJobReportsFailureInsteadOfPrintingSuccess() {
        assertEquals("failed", AndroidPrintRequest.launch(() -> null));
    }

    @Test
    public void createdPrintJobReportsPrintingSuccess() {
        Object createdJob = new Object();
        assertEquals("printed", AndroidPrintRequest.launch(() -> createdJob));
    }

    @Test
    public void printLaunchExceptionReportsFailure() {
        assertEquals("failed", AndroidPrintRequest.launch(() -> {
            throw new IllegalStateException("Print service unavailable");
        }));
    }
}
