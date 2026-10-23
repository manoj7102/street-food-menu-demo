package com.kingvadapav.app;

import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import org.junit.Test;

public final class BackNavigationRequestTest {
    private final BackNavigationRequest request = new BackNavigationRequest(
        new TrustedOrigin("https://king-vadapav.onrender.com")
    );

    @Test
    public void onlyEvaluatesThePageHandlerOnTheTrustedOrigin() {
        assertTrue(request.shouldAskPage("https://king-vadapav.onrender.com/admin"));
        assertFalse(request.shouldAskPage("https://attacker.example/"));
        assertFalse(request.shouldAskPage(null));
    }

    @Test
    public void onlyExplicitFalsePermitsNativeBackOnTheSameTrustedPage() {
        assertTrue(request.shouldUseNativeBack("https://king-vadapav.onrender.com/", "false"));
        assertFalse(request.shouldUseNativeBack("https://king-vadapav.onrender.com/", "true"));
        assertFalse(request.shouldUseNativeBack("https://king-vadapav.onrender.com/", "null"));
        assertFalse(request.shouldUseNativeBack("https://king-vadapav.onrender.com/", null));
        assertFalse(request.shouldUseNativeBack("https://attacker.example/", "false"));
    }
}
