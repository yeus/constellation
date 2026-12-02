package space.taskyon.constellation.plugin

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.os.Build
import androidx.core.app.NotificationCompat

internal object ShareServiceContract {
  const val ACTION_IMPORT_SOURCE_STATE = "space.taskyon.constellation.IMPORT_SOURCE_STATE"
  const val ACTION_SET_SHARING_BEHAVIOR = "space.taskyon.constellation.SET_SHARING_BEHAVIOR"
  const val ACTION_CLEAR_OLD_PEERS = "space.taskyon.constellation.CLEAR_OLD_PEERS"
  const val ACTION_ADOPT_PEER_NAME = "space.taskyon.constellation.ADOPT_PEER_NAME"
  const val ACTION_SET_PEER_NAMES = "space.taskyon.constellation.SET_PEER_NAMES"
  const val ACTION_RECEIVER_START = "space.taskyon.constellation.RECEIVER_START"
  const val ACTION_RECEIVER_STOP = "space.taskyon.constellation.RECEIVER_STOP"
  const val EXTRA_OPEN_SHARING_SETTINGS = "space.taskyon.constellation.OPEN_SHARING_SETTINGS"
  @Volatile var receiverStatus: String? = null
  @Volatile var currentStatus: String? = null
  @Volatile var serviceRunning: Boolean = false
  @Volatile var startPending: Boolean = false
  @Volatile var networkRestriction: String? = null
  @Volatile var sampling: String = "balanced"
  const val ACTION_START = "space.taskyon.constellation.START_LOCATION_SHARE"
  const val ACTION_RESTORE = "space.taskyon.constellation.RESTORE_LOCATION_SHARES"
  const val ACTION_STOP_SHARE = "space.taskyon.constellation.STOP_LOCATION_SHARE_LINK"
  const val ACTION_SET_PAUSED = "space.taskyon.constellation.SET_LOCATION_SHARING_PAUSED"
  const val EXTRA_PAUSED = "space.taskyon.constellation.PAUSED"
  const val ACTION_SET_VISIBLE = "space.taskyon.constellation.SET_LOCATION_SHARING_VISIBILITY"
  const val ACTION_SET_ACTIVE_VIEWING = "space.taskyon.constellation.SET_ACTIVE_VIEWING"
  const val ACTION_SET_VIEWER_NAME = "space.taskyon.constellation.SET_LOCATION_VIEWER_NAME"
  const val ACTION_STOP = "space.taskyon.constellation.STOP_LOCATION_SHARE"
  const val ACTION_BLOCK_VIEWER = "space.taskyon.constellation.BLOCK_LOCATION_VIEWER"
  const val ACTION_DEVICE_COMPARISON = "space.taskyon.constellation.DEVICE_COMPARISON"
  const val ACTION_REPLACE_BACKGROUND_OWNER = "space.taskyon.constellation.REPLACE_BACKGROUND_OWNER"
  const val ACTION_APPROVE_VIEWER = "space.taskyon.constellation.APPROVE_LOCATION_VIEWER"
  const val ACTION_APPROVE_RETURN_LINK = "space.taskyon.constellation.APPROVE_RETURN_LINK"
  const val ACTION_DISMISS_RETURN_OFFER = "space.taskyon.constellation.DISMISS_RETURN_OFFER"
  const val ACTION_DISMISS_STOPPED_VIEWER = "space.taskyon.constellation.DISMISS_STOPPED_VIEWER"
  const val ACTION_COMMAND_COMPLETE = "space.taskyon.constellation.RETURN_COMMAND_COMPLETE"
  const val EXTRA_REQUEST_ID = "space.taskyon.constellation.REQUEST_ID"
  const val EXTRA_ERROR = "space.taskyon.constellation.COMMAND_ERROR"
  const val EXTRA_REQUEST = "space.taskyon.constellation.SHARE_REQUEST"
  const val EXTRA_VISIBLE = "space.taskyon.constellation.VISIBLE"
  const val EXTRA_SHARE_ID = "space.taskyon.constellation.SHARE_ID"
  const val EXTRA_FINGERPRINT = "space.taskyon.constellation.VIEWER_FINGERPRINT"
  const val EXTRA_PEER_ID = "space.taskyon.constellation.PEER_ID"
  const val EXTRA_NAME = "space.taskyon.constellation.VIEWER_NAME"
  const val CHANNEL_ID = "constellation-location-share-v1"
  const val NOTIFICATION_ID = 4107
}

/**
 * The notification shows remaining whole minutes rounded up. Returns the delay until
 * that text changes, or null when the link has already expired.
 */
internal fun millisUntilExpiryTextChanges(expiresAt: Long, now: Long): Long? {
  val remaining = expiresAt - now
  return if (remaining <= 0L) null else (remaining - 1L) % 60_000L + 1L
}

/** Everything the foreground notification shows; equal values render identically. */
internal data class ShareNotificationContent(
  val body: String,
  val sharing: Boolean = true,
  val paused: Boolean = false,
  val receiving: Boolean = false,
)

internal object ShareNotification {
  fun build(context: Context, content: ShareNotificationContent): Notification {
    val (body, sharing, paused, receiving) = content
    ensureChannel(context)
    val stopIntent = Intent(context, LocationShareService::class.java)
      .setAction(ShareServiceContract.ACTION_STOP)
    val stopPending = PendingIntent.getService(
      context,
      ShareServiceContract.NOTIFICATION_ID,
      stopIntent,
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
    )
    val pauseIntent = Intent(context, LocationShareService::class.java)
      .setAction(ShareServiceContract.ACTION_SET_PAUSED)
      .putExtra(ShareServiceContract.EXTRA_PAUSED, !paused)
    val pausePending = PendingIntent.getService(
      context,
      ShareServiceContract.NOTIFICATION_ID + 1,
      pauseIntent,
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
    )
    val builder = NotificationCompat.Builder(context, ShareServiceContract.CHANNEL_ID)
      .setSmallIcon(R.drawable.ic_stat_constellation)
      .setContentTitle(
        when {
          sharing -> if (paused) "Constellation sharing is paused" else "Constellation is sharing your location"
          receiving -> "Constellation is following saved peers"
          else -> "Constellation is sending ended-link notices"
        },
      )
      .setContentText(body)
      .setCategory(Notification.CATEGORY_SERVICE)
      .setOngoing(true)
      .setOnlyAlertOnce(true)
      .setSilent(true)
      .setPriority(NotificationCompat.PRIORITY_LOW)
    if (sharing || !receiving) {
      builder.addAction(
        0,
        if (!sharing) "Stop notices" else if (paused) "Resume sharing" else "Pause sharing",
        if (sharing) pausePending else stopPending,
      )
    }
    if (receiving) {
      context.packageManager.getLaunchIntentForPackage(context.packageName)?.let { settings ->
        // Preserve NEW_TASK and other flags supplied by the launcher intent.
        settings.addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP)
        settings.putExtra(ShareServiceContract.EXTRA_OPEN_SHARING_SETTINGS, true)
        builder.addAction(0, "Open sharing settings", PendingIntent.getActivity(
          context, ShareServiceContract.NOTIFICATION_ID + 2, settings,
          PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        ))
      }
    }
    context.packageManager.getLaunchIntentForPackage(context.packageName)?.let { launch ->
      launch.flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
      builder.setContentIntent(PendingIntent.getActivity(
        context,
        ShareServiceContract.NOTIFICATION_ID,
        launch,
        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
      ))
    }
    return builder.build()
  }

  fun update(context: Context, content: ShareNotificationContent) {
    context.getSystemService(NotificationManager::class.java)
      .notify(ShareServiceContract.NOTIFICATION_ID, build(context, content))
  }

  private fun ensureChannel(context: Context) {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
    val channel = NotificationChannel(
      ShareServiceContract.CHANNEL_ID,
      "Active location sharing",
      NotificationManager.IMPORTANCE_LOW,
    ).apply {
      enableVibration(false)
      setSound(null, null)
      setShowBadge(false)
    }
    context.getSystemService(NotificationManager::class.java).createNotificationChannel(channel)
  }
}
