package com.meetingintel.net

import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

class SsrfGuardTest {

    @Test
    fun loopbackCompanionIsAllowed() {
        assertEquals("http://127.0.0.1:8787", SsrfGuard.validate("http://127.0.0.1:8787").toString())
        assertTrue(SsrfGuard.validate("http://localhost:8787/v1").path == "/v1")
        assertTrue(SsrfGuard.validate("https://companion.example.test:8443").scheme == "https")
    }

    @Test
    fun cleartextToRoutableHostsIsRefused() {
        assertThrows(SsrfGuard.Reject::class.java) { SsrfGuard.validate("http://10.0.0.5:8787") }
        assertThrows(SsrfGuard.Reject::class.java) { SsrfGuard.validate("http://169.254.169.254") }
        assertThrows(SsrfGuard.Reject::class.java) { SsrfGuard.validate("http://internal.corp") }
    }

    @Test
    fun malformedAndCredentialUrlsAreRefused() {
        assertThrows(SsrfGuard.Reject::class.java) { SsrfGuard.validate("127.0.0.1:8787") }
        assertThrows(SsrfGuard.Reject::class.java) { SsrfGuard.validate("ftp://127.0.0.1") }
        assertThrows(SsrfGuard.Reject::class.java) { SsrfGuard.validate("http://user:pass@127.0.0.1") }
        assertThrows(SsrfGuard.Reject::class.java) { SsrfGuard.validate("") }
    }

    @Test
    fun logsNeverCarryCredentials() {
        val sanitized = SsrfGuard.sanitizeForLog("http://token:secret@127.0.0.1:8787/v1/meetings")
        assertTrue("token must not reach the log: $sanitized", !sanitized.contains("secret"))
        assertTrue(sanitized.contains("127.0.0.1"))
    }
}
