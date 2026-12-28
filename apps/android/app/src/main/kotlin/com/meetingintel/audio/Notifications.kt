package com.meetingintel.audio

import android.app.NotificationChannel
import android.app.NotificationManager
import android.content.Context
import com.meetingintel.R

/** Notification channels are created on first use; the recording channel must never be
 *  dismissible-looking, because it is the user's only durable signal that audio is being
 *  captured (Section 13). */
fun ensureChannel(context: Context) {
    val manager = context.getSystemService(NotificationManager::class.java) ?: return
    val recording = NotificationChannel(
        RecordingService.CHANNEL_ID,
        context.getString(R.string.notif_channel_recording),
        NotificationManager.IMPORTANCE_LOW,
    ).apply {
        setShowBadge(false)
        lockscreenVisibility = android.app.Notification.VISIBILITY_PRIVATE
        // IMPORTANCE_LOW is already silent; no sound channel for the recorder.
    }
    val sync = NotificationChannel(
        SYNC_CHANNEL_ID,
        context.getString(R.string.notif_channel_sync),
        NotificationManager.IMPORTANCE_MIN,
    ).apply { setShowBadge(false) }
    manager.createNotificationChannel(recording)
    manager.createNotificationChannel(sync)
}

const val SYNC_CHANNEL_ID = "sync"
