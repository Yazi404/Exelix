package com.exelix.ai

import android.accessibilityservice.AccessibilityService
import android.accessibilityservice.GestureDescription
import android.graphics.Color
import android.graphics.Path
import android.graphics.PixelFormat
import android.graphics.Rect
import android.os.Bundle
import android.view.Gravity
import android.view.WindowManager
import android.view.accessibility.AccessibilityEvent
import android.view.accessibility.AccessibilityNodeInfo
import android.widget.TextView
import org.json.JSONArray
import org.json.JSONObject
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

// Reads the Binance app's screen and performs taps for Exelix. Only receives events from com.binance.dev.
class ExelixAccessibilityService : AccessibilityService() {

    @Volatile var currentPackage: String = ""
    @Volatile var lastBinanceNodes: JSONArray = JSONArray()
    @Volatile private var recordLatch: CountDownLatch? = null
    @Volatile private var recorded: JSONObject? = null
    private var overlay: TextView? = null

    override fun onServiceConnected() { instance = this }
    override fun onDestroy() { instance = null; removeOverlay(); super.onDestroy() }
    override fun onInterrupt() {}

    override fun onAccessibilityEvent(e: AccessibilityEvent) {
        val pkg = e.packageName?.toString() ?: return
        if (e.eventType == AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED) currentPackage = pkg
        if (pkg != BINANCE) return
        when (e.eventType) {
            AccessibilityEvent.TYPE_VIEW_CLICKED, AccessibilityEvent.TYPE_VIEW_FOCUSED -> {
                val latch = recordLatch
                val src = e.source
                if (latch != null && src != null) { recorded = describe(src); latch.countDown() }
            }
            AccessibilityEvent.TYPE_WINDOW_CONTENT_CHANGED, AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED -> {
                val now = System.currentTimeMillis()
                if (now - lastSnap > 700) { lastSnap = now; rootInActiveWindow?.let { lastBinanceNodes = snapshot(it) } }
            }
        }
    }
    private var lastSnap = 0L

    fun binanceOnScreen(): Boolean = rootInActiveWindow?.packageName?.toString() == BINANCE

    // ---- reading ----
    private fun label(n: AccessibilityNodeInfo): String {
        val t = n.text?.toString()?.trim().orEmpty()
        return if (t.isNotEmpty()) t else n.contentDescription?.toString()?.trim().orEmpty()
    }
    private fun describe(n: AccessibilityNodeInfo): JSONObject {
        val r = Rect(); n.getBoundsInScreen(r)
        var text = label(n)
        if (text.isEmpty()) { // a clickable container: use its first labelled child
            for (i in 0 until n.childCount) { val c = n.getChild(i) ?: continue; val l = label(c); if (l.isNotEmpty()) { text = l; break } }
        }
        return JSONObject().put("text", text).put("viewId", n.viewIdResourceName ?: "")
            .put("x", r.exactCenterX().toDouble()).put("y", r.exactCenterY().toDouble())
            .put("w", r.width()).put("h", r.height()).put("clickable", n.isClickable).put("editable", n.isEditable)
    }
    fun snapshot(root: AccessibilityNodeInfo): JSONArray {
        val out = JSONArray()
        fun walk(n: AccessibilityNodeInfo?, depth: Int) {
            if (n == null || depth > 40 || out.length() > 600) return
            if (n.isVisibleToUser && (label(n).isNotEmpty() || n.isClickable || n.isEditable)) {
                val d = describe(n); if (d.getString("text").isNotEmpty() || d.getString("viewId").isNotEmpty()) out.put(d)
            }
            for (i in 0 until n.childCount) walk(n.getChild(i), depth + 1)
        }
        walk(root, 0)
        return out
    }
    fun readScreen(): JSONArray = rootInActiveWindow?.takeIf { it.packageName == BINANCE }?.let { snapshot(it).also { s -> lastBinanceNodes = s } } ?: lastBinanceNodes

    // ---- acting ----
    fun tap(x: Float, y: Float): Boolean {
        val path = Path().apply { moveTo(x, y) }
        val g = GestureDescription.Builder().addStroke(GestureDescription.StrokeDescription(path, 0, 60)).build()
        val latch = CountDownLatch(1); var ok = false
        dispatchGesture(g, object : GestureResultCallback() {
            override fun onCompleted(d: GestureDescription?) { ok = true; latch.countDown() }
            override fun onCancelled(d: GestureDescription?) { latch.countDown() }
        }, null)
        latch.await(3, TimeUnit.SECONDS)
        return ok
    }

    private fun find(root: AccessibilityNodeInfo, text: String, viewId: String): AccessibilityNodeInfo? {
        if (viewId.isNotEmpty()) {
            val byId = root.findAccessibilityNodeInfosByViewId(viewId).filter { it.isVisibleToUser }
            if (byId.size == 1 || (byId.isNotEmpty() && text.isEmpty())) return byId[0]
            byId.firstOrNull { label(it).equals(text, true) || describe(it).getString("text").equals(text, true) }?.let { return it }
        }
        if (text.isEmpty()) return null
        val cands = root.findAccessibilityNodeInfosByText(text).filter { it.isVisibleToUser }
        return cands.firstOrNull { label(it).equals(text, true) } ?: cands.firstOrNull()
    }

    fun tapNode(text: String, viewId: String): Boolean {
        val root = rootInActiveWindow ?: return false
        if (root.packageName != BINANCE) return false
        val n = find(root, text, viewId) ?: return false
        var c: AccessibilityNodeInfo? = n
        while (c != null && !c.isClickable) c = c.parent
        if (c != null && c.performAction(AccessibilityNodeInfo.ACTION_CLICK)) return true
        val r = Rect(); n.getBoundsInScreen(r)
        return tap(r.exactCenterX(), r.exactCenterY())
    }

    fun typeText(text: String): Boolean {
        val root = rootInActiveWindow ?: return false
        val f = root.findFocus(AccessibilityNodeInfo.FOCUS_INPUT) ?: return false
        if (!f.isEditable) return false
        val args = Bundle().apply { putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, text) }
        return f.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, args)
    }

    fun recordTap(timeoutSec: Long): JSONObject? {
        recorded = null
        val latch = CountDownLatch(1); recordLatch = latch
        latch.await(timeoutSec, TimeUnit.SECONDS)
        recordLatch = null
        return recorded
    }

    // ---- small status strip over the Binance app ----
    fun setOverlay(text: String) {
        val wm = getSystemService(WindowManager::class.java)
        if (text.isEmpty()) { removeOverlay(); return }
        val v = overlay ?: TextView(this).also { tv ->
            tv.setBackgroundColor(Color.argb(200, 11, 14, 17)); tv.setTextColor(Color.rgb(240, 185, 11)); tv.textSize = 11f
            tv.setPadding(16, 6, 16, 6)
            val lp = WindowManager.LayoutParams(WindowManager.LayoutParams.WRAP_CONTENT, WindowManager.LayoutParams.WRAP_CONTENT,
                WindowManager.LayoutParams.TYPE_ACCESSIBILITY_OVERLAY,
                WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE, PixelFormat.TRANSLUCENT)
            lp.gravity = Gravity.TOP or Gravity.CENTER_HORIZONTAL; lp.y = 4
            wm?.addView(tv, lp); overlay = tv
        }
        v.text = text
    }
    private fun removeOverlay() { overlay?.let { try { getSystemService(WindowManager::class.java)?.removeView(it) } catch (_: Exception) {} }; overlay = null }

    companion object {
        const val BINANCE = "com.binance.dev"
        @Volatile var instance: ExelixAccessibilityService? = null
    }
}
