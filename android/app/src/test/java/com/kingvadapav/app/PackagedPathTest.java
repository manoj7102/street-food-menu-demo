package com.kingvadapav.app;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNull;

import org.junit.Test;

public final class PackagedPathTest {
    @Test
    public void mapsDocumentRoutesToPackagedPages() {
        assertEquals("index.html", PackagedPath.forRequestPath("/"));
        assertEquals("index.html", PackagedPath.forRequestPath("/admin"));
        assertEquals("index.html", PackagedPath.forRequestPath("/admin/"));
        assertEquals("login.html", PackagedPath.forRequestPath("/login.html"));
        assertEquals("addresses.html", PackagedPath.forRequestPath("/addresses.html"));
    }

    @Test
    public void mapsOnlyKnownOfflineResources() {
        assertEquals("menu.json", PackagedPath.forRequestPath("/menu.json"));
        assertEquals("service-worker.js", PackagedPath.forRequestPath("/service-worker.js"));
        assertEquals("assets/menu/tea.jpg", PackagedPath.forRequestPath("/assets/menu/tea.jpg"));
        assertNull(PackagedPath.forRequestPath("/unknown-page"));
    }

    @Test
    public void leavesEveryApiRequestOnTheLiveNetwork() {
        assertNull(PackagedPath.forRequestPath("/api"));
        assertNull(PackagedPath.forRequestPath("/api/menu"));
        assertNull(PackagedPath.forRequestPath("/api/menu-images/item-1"));
    }

    @Test
    public void rejectsPathsThatCouldEscapeThePackagedAssetDirectory() {
        assertNull(PackagedPath.forRequestPath("/assets/../index.html"));
        assertNull(PackagedPath.forRequestPath("/assets\\menu\\tea.jpg"));
        assertNull(PackagedPath.forRequestPath("/assets//tea.jpg"));
        assertNull(PackagedPath.forRequestPath(null));
    }
}
