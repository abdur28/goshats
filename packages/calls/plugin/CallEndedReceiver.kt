package com.goshats

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.util.Log
import java.net.HttpURLConnection
import java.net.URL
import kotlin.concurrent.thread
import org.json.JSONObject

/**
 * Tells our server when a call is declined, or rings out, while the app is closed. No JavaScript
 * runs at that point, so without this the caller would keep waiting. The one-time key that came
 * with the call is the proof, as nobody is signed in here.
 *
 * Copied into each app by with-calls.js, which also sets the package name.
 */
class CallEndedReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val payload = intent.getStringExtra("payload")?.let { JSONObject(it) } ?: return
        val unanswered =
            when (intent.getStringExtra("eventName")) {
                "onCallEnded" -> false
                // Any other reason came from the server, which already knows.
                "onCallReportedEnded" ->
                    if (payload.optString("reason") == "unanswered") true else return
                else -> return
            }

        val call = payload.optJSONObject("session")?.optJSONObject("incomingCallEvent") ?: return
        val declineKey = call.optJSONObject("metadata")?.optString("declineKey").orEmpty()
        if (declineKey.isEmpty()) return
        val body =
            JSONObject()
                .put("callId", call.optString("serverCallId"))
                .put("declineKey", declineKey)
                .put("unanswered", unanswered)
                .toString()

        val pending = goAsync()
        thread {
            try {
                val connection = URL(DECLINE_URL).openConnection() as HttpURLConnection
                connection.requestMethod = "POST"
                // Generous, as the server may be waking up. Android allows a minute here.
                connection.connectTimeout = 10_000
                connection.readTimeout = 20_000
                connection.doOutput = true
                connection.setRequestProperty("Content-Type", "application/json")
                connection.outputStream.use { it.write(body.toByteArray()) }
                Log.i(TAG, "Call end sent: ${connection.responseCode}")
                connection.disconnect()
            } catch (error: Exception) {
                Log.w(TAG, "Call end not sent: ${error.message}")
            } finally {
                pending.finish()
            }
        }
    }

    private companion object {
        const val TAG = "GoShatsCalls"
        const val DECLINE_URL = "https://us-central1-goshats.cloudfunctions.net/declineCall"
    }
}
