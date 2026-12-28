package com.meetingintel.net

import java.net.InetAddress
import java.net.URI

/**
 * Companion endpoint policy (AI-Meeting-Master-Plan.md Section 13).
 *
 * The mobile client only ever talks to a *user-paired* companion. To keep that promise:
 *  * the scheme must be `https`, or `http` **only** to loopback (the desktop companion on
 *    127.0.0.1, which the network security config also allows);
 *  * credentials embedded in the URL are refused — the bearer token comes from the
 *    EncryptedSharedPreferences-backed keystore instead;
 *  * hosts that resolve to private / link-local / loopback-but-not-localhost addresses are
 *    refused for `http`, so a malicious pairing QR cannot point the app at an internal
 *    network service.
 */
object SsrfGuard {
    class Reject(reason: String) : IllegalArgumentException(reason)

    fun validate(raw: String): URI {
        val uri = runCatching { URI(raw.trim()) }.getOrElse { throw Reject("malformed url: ${it.message}") }
        val scheme = uri.scheme?.lowercase() ?: throw Reject("missing scheme")
        if (scheme !in setOf("http", "https")) throw Reject("scheme '$scheme' is not allowed")
        if (uri.userInfo != null) throw Reject("credentials in the URL are not allowed")
        val host = uri.host?.takeIf { it.isNotBlank() } ?: throw Reject("missing host")
        if (!uri.isAbsolute) throw Reject("relative url is not allowed")
        val port = uri.port
        if (port == 0 || port > 65_535) throw Reject("invalid port")

        if (scheme == "http") {
            val loopbackName = host == "127.0.0.1" || host == "localhost" || host == "[::1]" || host == "::1"
            if (!loopbackName) {
                // 10.x / 172.16-31.x / 192.168.x / 169.254.x / ::1 variants
                val addresses = runCatching { InetAddress.getAllByName(host).toList() }.getOrElse {
                    // On a JVM unit test (Robolectric) DNS may be blocked: treat an
                    // unresolvable non-loopback host as unsafe rather than as allowed.
                    throw Reject("host '$host' cannot be resolved; use https for remote endpoints")
                }
                val anyNonLoopback = addresses.any { !it.isLoopbackAddress }
                val anyPrivate = addresses.any {
                    it.isSiteLocalAddress || it.isLinkLocalAddress || it.isAnyLocalAddress
                }
                if (anyNonLoopback || anyPrivate) {
                    throw Reject("cleartext http is only allowed to 127.0.0.1 for the companion")
                }
            }
        }
        return uri
    }

    /** The pairing token is a secret: never log it, never put it in a URL. */
    fun sanitizeForLog(raw: String): String {
        val uri = runCatching { URI(raw) }.getOrNull() ?: return "<unparseable>"
        val port = if (uri.port > 0) ":${uri.port}" else ""
        return "${uri.scheme}://${uri.host}$port${uri.path ?: ""}"
    }
}
