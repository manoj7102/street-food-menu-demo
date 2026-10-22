package com.kingvadapav.app;

import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import org.junit.Test;

public final class TrustedOriginTest {
    private final TrustedOrigin origin = new TrustedOrigin("https://king-vadapav.onrender.com");

    @Test
    public void acceptsPagesFromTheConfiguredHttpsOrigin() {
        assertTrue(origin.allows("https://king-vadapav.onrender.com/"));
        assertTrue(origin.allows("https://king-vadapav.onrender.com/index.html?receipt=1#order"));
        assertTrue(origin.allows("https://king-vadapav.onrender.com:443/admin"));
    }

    @Test
    public void rejectsOtherSchemesHostsAndPorts() {
        assertFalse(origin.allows("http://king-vadapav.onrender.com/"));
        assertFalse(origin.allows("https://king-vadapav.onrender.com.evil.example/"));
        assertFalse(origin.allows("https://king-vadapav.onrender.com:444/"));
        assertFalse(origin.allows("not a URL"));
        assertFalse(origin.allows(null));
    }
}
