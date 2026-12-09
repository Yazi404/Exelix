package com.exelix.ai

import android.app.Activity
import android.content.Intent
import android.net.Uri
import android.provider.Settings
import android.view.WindowManager
import android.webkit.JavascriptInterface
import android.webkit.WebView
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.Executors

// JavaScript bridge: window.ExelixAndroid.call(id, method, argsJson) -> window.__exelixCb(id, resultJson)
class Bridge(private val act: Activity, private val web: WebView) {
    private val pool = Executors.newCachedThreadPool()
    private val svc get() = ExelixAccessibilityService.instance

    @JavascriptInterface
    fun call(id: Int, method: String, argsJson: String) {
        pool.execute {
            val out = JSONObject()
            try {
                val a = JSONObject(argsJson)
                out.put("result", run(method, a))
            } catch (e: Exception) {
                out.put("error", e.message ?: e.toString())
            }
            val js = "window.__exelixCb($id, ${JSONObject.quote(out.toString())})"
            web.post { web.evaluateJavascript(js, null) }
        }
    }

    private fun needSvc(): ExelixAccessibilityService =
        svc ?: throw IllegalStateException("Turn on the Exelix accessibility service first (Screen tab → Open settings).")

    private fun onUi(block: () -> Unit) { act.runOnUiThread(block) }

    private fun run(m: String, a: JSONObject): Any? = when (m) {
        "http" -> http(a)
        "status" -> JSONObject().put("service", svc != null).put("binance", act.packageManager.getLaunchIntentForPackage(ExelixAccessibilityService.BINANCE) != null)
        "openAccessibilitySettings" -> { onUi { act.startActivity(Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) }; true }
        "openBinance" -> { openBinance(); true }
        "ensureBinanceForeground" -> {
            val s = needSvc()
            if (!s.binanceOnScreen()) { openBinance(); var tries = 0; while (!s.binanceOnScreen() && tries++ < 30) Thread.sleep(100) }
            Thread.sleep(300); s.binanceOnScreen()
        }
        "tap" -> needSvc().tap(a.getDouble("x").toFloat(), a.getDouble("y").toFloat())
        "tapNode" -> needSvc().tapNode(a.optString("text"), a.optString("viewId"))
        "typeText" -> needSvc().typeText(a.getString("text"))
        "readScreen" -> needSvc().readScreen()
        "recordTap" -> needSvc().recordTap(30) ?: throw IllegalStateException("No tap seen in the Binance app within 30 seconds.")
        "setOverlay" -> { val t = a.optString("text"); svc?.let { s -> onUi { s.setOverlay(t) } }; true }
        "keepAwake" -> { val on = a.optBoolean("on"); onUi { if (on) act.window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON) else act.window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON) }; true }
        else -> throw IllegalArgumentException("Unknown method $m")
    }

    private fun openBinance() {
        val i = act.packageManager.getLaunchIntentForPackage(ExelixAccessibilityService.BINANCE)
            ?: Intent(Intent.ACTION_VIEW, Uri.parse("https://www.binance.com/en/futures/BTCUSDT"))
        i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        onUi { act.startActivity(i) }
    }

    // Binance requests only. Signed calls need the X-MBX-APIKEY header, which browsers block across origins.
    private fun http(a: JSONObject): JSONObject {
        val url = a.getString("url")
        require(Regex("^https://(fapi|demo-fapi)\\.binance\\.com/").containsMatchIn(url)) { "Blocked URL" }
        val c = URL(url).openConnection() as HttpURLConnection
        c.requestMethod = a.optString("method", "GET"); c.connectTimeout = 10000; c.readTimeout = 15000
        a.optJSONObject("headers")?.let { h -> h.keys().forEach { k -> c.setRequestProperty(k, h.getString(k)) } }
        val body = a.optString("body", "")
        if (body.isNotEmpty() && body != "null") { c.doOutput = true; c.outputStream.use { it.write(body.toByteArray()) } }
        val code = c.responseCode
        val text = (if (code >= 400) c.errorStream else c.inputStream)?.bufferedReader()?.use { it.readText() } ?: ""
        return JSONObject().put("status", code).put("body", text)
    }
}
