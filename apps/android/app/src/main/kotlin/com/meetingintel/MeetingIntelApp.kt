package com.meetingintel

import android.app.Application
import com.meetingintel.audio.ensureChannel

/**
 * Application entry. Channels are created eagerly: the recording notification is the consent
 * surface, so it must exist before any capture request is accepted.
 */
class MeetingIntelApp : Application() {
    override fun onCreate() {
        super.onCreate()
        ensureChannel(this)
    }
}
