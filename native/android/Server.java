package jp.tomk79.anomalyhunt.runner;

import android.accessibilityservice.AccessibilityServiceInfo;
import android.app.Instrumentation;
import android.app.UiAutomation;
import android.graphics.Rect;
import android.net.LocalServerSocket;
import android.net.LocalSocket;
import android.os.Bundle;
import android.os.SystemClock;
import android.view.InputDevice;
import android.view.KeyEvent;
import android.view.MotionEvent;
import android.view.accessibility.AccessibilityNodeInfo;
import android.view.accessibility.AccessibilityWindowInfo;
import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import org.json.JSONArray;
import org.json.JSONObject;

/** エミュレーターの中で動く操作役。1行の JSON で命令を受け、1行の JSON で答えます。公開された API だけを使います。 */
public class Server extends Instrumentation {
  private String token;
  private UiAutomation ui;
  private android.app.Activity marker;

  @Override public void onCreate(Bundle args) { super.onCreate(args); token = args.getString("token"); start(); }

  @Override public void onStart() {
    ui = getUiAutomation();
    AccessibilityServiceInfo info = ui.getServiceInfo();
    info.flags |= AccessibilityServiceInfo.FLAG_RETRIEVE_INTERACTIVE_WINDOWS | AccessibilityServiceInfo.FLAG_REPORT_VIEW_IDS | AccessibilityServiceInfo.FLAG_INCLUDE_NOT_IMPORTANT_VIEWS;
    ui.setServiceInfo(info);
    try (LocalServerSocket server = new LocalServerSocket("anomalyhunt-" + token.substring(0, 8))) {
      try (LocalSocket s = server.accept()) { serve(s); }
    } catch (Exception e) { android.util.Log.e("anomalyhunt", "終了します", e); }
    finish(0, new Bundle()); // 命令する側がいなくなったら、残らずに終わる
  }
  private void serve(LocalSocket s) throws Exception {
    BufferedReader in = new BufferedReader(new InputStreamReader(s.getInputStream(), StandardCharsets.UTF_8)); OutputStream out = s.getOutputStream();
    for (String line; (line = in.readLine()) != null; ) {
      JSONObject r = new JSONObject(line);
      if (!token.equals(r.optString("token"))) return;
      JSONObject a = new JSONObject().put("id", r.opt("id"));
      try { Object v = perform(r); a.put("value", v == null ? JSONObject.NULL : v); } catch (Throwable e) { a.put("error", String.valueOf(e.getMessage())); }
      out.write((a + "\n").getBytes(StandardCharsets.UTF_8)); out.flush();
    }
  }
  private Object perform(JSONObject r) throws Exception {
    float x = (float) r.optDouble("x", 0), y = (float) r.optDouble("y", 0);
    switch (r.getString("op")) {
      case "ping": return "pong";
      case "tree": {
        // 前に読んだ結果が手元に残り、WebView の中の変化が反映されないことがある。設定し直すと捨てられる
        ui.setServiceInfo(ui.getServiceInfo());
        JSONArray roots = new JSONArray();
        // 手前の画面から順に並ぶ。上下の OS の表示は含めない。キーボードは、隠れている範囲だけを最後に伝える
        for (AccessibilityWindowInfo w : ui.getWindows()) {
          if (w.getType() != AccessibilityWindowInfo.TYPE_APPLICATION) continue;
          AccessibilityNodeInfo root = w.getRoot(); if (root != null) { JSONObject n = node(root); n.put("package", String.valueOf(root.getPackageName())); roots.put(n); }
        }
        for (AccessibilityWindowInfo w : ui.getWindows()) if (w.getType() == AccessibilityWindowInfo.TYPE_INPUT_METHOD) {
          Rect b = new Rect(); w.getBoundsInScreen(b);
          roots.put(new JSONObject().put("role", "keyboard").put("name", "").put("id", "").put("enabled", true).put("children", new JSONArray()).put("rect", new JSONArray(new int[] { b.left, b.top, b.width(), b.height() })));
        }
        return roots;
      }
      case "screen": { // 画像に写りうるもの全部。通知など OS の表示も含める。中身を読めないウィンドウがあれば null
        ui.setServiceInfo(ui.getServiceInfo()); // 手元に残った、前の画面の情報を捨てる
        missing = false; JSONArray roots = new JSONArray(); boolean unread = false;
        for (AccessibilityWindowInfo w : ui.getWindows()) {
          AccessibilityNodeInfo root = w.getRoot(); boolean ime = w.getType() == AccessibilityWindowInfo.TYPE_INPUT_METHOD;
          if (root == null && !ime) { unread = true; continue; } if (root != null && getContext().getPackageName().contentEquals(String.valueOf(root.getPackageName()))) continue;
          Rect b = new Rect(); w.getBoundsInScreen(b); if (ime) roots.put(new JSONObject().put("role", "keyboard").put("name", "").put("id", "").put("enabled", true).put("children", new JSONArray()).put("rect", new JSONArray(new int[] { b.left, b.top, b.width(), b.height() }))); else roots.put(node(root).put("package", String.valueOf(root.getPackageName())));
        }
        return unread || missing ? JSONObject.NULL : roots;
      }
      case "marker": {
        if (marker == null || marker.isDestroyed() || !marker.hasWindowFocus()) { Marker.shown = null; marker = startActivitySync(new android.content.Intent(getTargetContext(), Marker.class).addFlags(android.content.Intent.FLAG_ACTIVITY_NEW_TASK)); }
        for (int i = 0; i < 50 && Marker.shown == null; i++) SystemClock.sleep(50);
        return new JSONArray(Marker.shown);
      }
      case "keyboard": { for (AccessibilityWindowInfo w : ui.getWindows()) if (w.getType() == AccessibilityWindowInfo.TYPE_INPUT_METHOD) return true; return false; }
      case "tap": gesture(x, y, x, y, 60, 0); return null;
      case "press": gesture(x, y, x, y, (long) (r.optDouble("seconds", 1) * 1000), 0); return null;
      case "drag": gesture(x, y, (float) r.getDouble("toX"), (float) r.getDouble("toY"), (long) (r.optDouble("seconds", 0.4) * 1000), (long) (r.optDouble("hold", 0) * 1000)); return null;
      case "doubleTap": gesture(x, y, x, y, 40, 0); SystemClock.sleep(80); gesture(x, y, x, y, 40, 0); return null;
      case "path": { // 指を付けたまま、点を順に通る。seconds は、点から点までの時間
        JSONArray p = r.getJSONArray("points"); long ms = (long) (r.optDouble("seconds", 0.25) * 1000), t = SystemClock.uptimeMillis();
        float ax = (float) p.getJSONArray(0).getDouble(0), ay = (float) p.getJSONArray(0).getDouble(1); send(t, MotionEvent.ACTION_DOWN, ax, ay);
        for (int i = 1; i < p.length(); i++) {
          float bx = (float) p.getJSONArray(i).getDouble(0), by = (float) p.getJSONArray(i).getDouble(1);
          for (long s = SystemClock.uptimeMillis(), d; (d = SystemClock.uptimeMillis() - s) < ms; SystemClock.sleep(12)) send(t, MotionEvent.ACTION_MOVE, ax + (bx - ax) * d / ms, ay + (by - ay) * d / ms);
          send(t, MotionEvent.ACTION_MOVE, bx, by); ax = bx; ay = by;
        }
        send(t, MotionEvent.ACTION_UP, ax, ay); return null; // 払う動きの勢いを残すため、止めずに離す
      }
      case "text": {
        // キー入力では日本語を送れないので、いまの欄の中身を1文字ずつ伸ばす
        AccessibilityNodeInfo f = editing(); for (int i = 0; i < 20 && f == null; i++) { SystemClock.sleep(100); f = editing(); }
        if (f == null) return false;
        Bundle b = new Bundle(); b.putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, r.getString("text"));
        return f.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, b);
      }
      case "insert": { // 操作役のキーボードから、いまの位置に入れる。替えた直後は、まだ欄とつながっていない
        for (int i = 0; i < 40; i++) {
          boolean[] done = new boolean[1]; String text = r.getString("text");
          runOnMainSync(() -> { android.view.inputmethod.InputConnection c = Keyboard.editor(); done[0] = c != null && c.commitText(text, 1); });
          if (done[0]) return true; SystemClock.sleep(100);
        }
        return false;
      }
      case "key": {
        int code = KeyEvent.keyCodeFromString("KEYCODE_" + r.getString("key")); if (code == KeyEvent.KEYCODE_UNKNOWN) throw new IllegalArgumentException("知らないキーです: " + r.getString("key"));
        long t = SystemClock.uptimeMillis(); int meta = r.optInt("meta", 0);
        for (int a : new int[] { KeyEvent.ACTION_DOWN, KeyEvent.ACTION_UP }) ui.injectInputEvent(new KeyEvent(t, SystemClock.uptimeMillis(), a, code, 0, meta), true);
        return null;
      }
      default: throw new IllegalArgumentException("知らない命令です");
    }
  }
  /** いまカーソルのある入力欄。WebView の中の欄は、WebView 自身がフォーカスを持つと答えることがあるので、中も探す */
  private AccessibilityNodeInfo editing() {
    AccessibilityNodeInfo f = ui.findFocus(AccessibilityNodeInfo.FOCUS_INPUT); if (f != null && f.isEditable()) return f;
    for (AccessibilityWindowInfo w : ui.getWindows()) if (w.getType() == AccessibilityWindowInfo.TYPE_APPLICATION) { AccessibilityNodeInfo e = editing(w.getRoot()); if (e != null) return e; }
    return null;
  }
  private static AccessibilityNodeInfo editing(AccessibilityNodeInfo n) {
    if (n == null) return null; if (n.isEditable() && n.isFocused()) return n;
    for (int i = 0; i < n.getChildCount(); i++) { AccessibilityNodeInfo e = editing(n.getChild(i)); if (e != null) return e; }
    return null;
  }
  private void gesture(float x, float y, float toX, float toY, long ms, long hold) {
    long t = SystemClock.uptimeMillis(); send(t, MotionEvent.ACTION_DOWN, x, y); if (hold > 0) SystemClock.sleep(hold);
    if (x == toX && y == toY) SystemClock.sleep(ms);
    else for (long s = SystemClock.uptimeMillis(), d; (d = SystemClock.uptimeMillis() - s) < ms; SystemClock.sleep(12)) send(t, MotionEvent.ACTION_MOVE, x + (toX - x) * d / ms, y + (toY - y) * d / ms);
    // 離す前に止めて、勢いで流れないようにする
    if (x != toX || y != toY) for (int i = 0; i < 8; i++) { send(t, MotionEvent.ACTION_MOVE, toX, toY); SystemClock.sleep(12); }
    send(t, MotionEvent.ACTION_UP, toX, toY);
  }
  private void send(long down, int action, float x, float y) {
    // 何で触ったかを省くと「不明」になり、指だけを受け付ける手描きの画面や、長押しで選ぶ一覧が反応しない
    MotionEvent.PointerProperties p = new MotionEvent.PointerProperties(); p.id = 0; p.toolType = MotionEvent.TOOL_TYPE_FINGER;
    MotionEvent.PointerCoords c = new MotionEvent.PointerCoords(); c.x = x; c.y = y; c.pressure = action == MotionEvent.ACTION_UP ? 0 : 1; c.size = 1;
    MotionEvent e = MotionEvent.obtain(down, SystemClock.uptimeMillis(), action, 1, new MotionEvent.PointerProperties[] { p }, new MotionEvent.PointerCoords[] { c }, 0, 0, 1, 1, 0, 0, InputDevice.SOURCE_TOUCHSCREEN, 0);
    ui.injectInputEvent(e, true); e.recycle();
  }
  private static String s(CharSequence c) { return c == null ? "" : c.toString(); }
  /** 読めなかった部品があったか。画面が切り替わる途中などに起こる */
  private boolean missing;
  private JSONObject node(AccessibilityNodeInfo n) throws Exception {
    Rect b = new Rect(); n.getBoundsInScreen(b); String role = role(n); boolean hint = n.isShowingHintText();
    String text = hint ? "" : s(n.getText()), desc = s(n.getContentDescription()), id = s(n.getViewIdResourceName());
    JSONObject o = new JSONObject().put("role", role).put("name", desc.isEmpty() ? (n.isEditable() || role.equals("combobox") ? "" : text) : desc).put("id", id.substring(id.indexOf('/') + 1))
      .put("rect", new JSONArray(new int[] { b.left, b.top, Math.max(0, b.width()), Math.max(0, b.height()) }) /* 隠れた部品は、負の大きさで返ることがある */).put("enabled", n.isEnabled()).put("focused", n.isFocused()).put("selected", n.isSelected()).put("visible", n.isVisibleToUser());
    if (n.isCheckable()) o.put("value", String.valueOf(n.isChecked())); else if (n.isEditable() || role.equals("combobox")) o.put("value", text); else if (!desc.isEmpty() && !text.isEmpty()) o.put("text", text);
    if (n.getHintText() != null) o.put("placeholder", s(n.getHintText()));
    if (n.isPassword()) o.put("secret", true);
    if (n.getActionList().contains(AccessibilityNodeInfo.AccessibilityAction.ACTION_SCROLL_RIGHT) || n.getActionList().contains(AccessibilityNodeInfo.AccessibilityAction.ACTION_SCROLL_LEFT)) o.put("sideways", true);
    // WebView の中の欄は、ラベルをヒントとして伝える
    AccessibilityNodeInfo label = n.getLabeledBy(); String web = n.getExtras().getString("AccessibilityNodeInfo.hint", "");
    if (label != null) o.put("label", s(label.getText())); else if (!web.isEmpty() && (n.isEditable() || role.equals("combobox"))) o.put("label", web);
    JSONArray kids = new JSONArray();
    // ウェブの選択欄は、閉じていても選択肢を子に持つ。開くと別のウィンドウに出るので、ここでは読まない
    boolean closed = role.equals("combobox") && !n.getExtras().getString("AccessibilityNodeInfo.chromeRole", "").isEmpty();
    for (int i = 0; !closed && i < n.getChildCount(); i++) { AccessibilityNodeInfo c = n.getChild(i); if (c != null) kids.put(node(c)); else missing = true; }
    return o.put("children", kids);
  }
  private static String role(AccessibilityNodeInfo n) {
    String c = s(n.getClassName()); c = c.substring(c.lastIndexOf('.') + 1);
    String web = n.getExtras().getString("AccessibilityNodeInfo.chromeRole", "");
    switch (web) {
      case "link": case "heading": case "button": case "tab": case "dialog": case "menu": case "switch": case "list": case "table": case "row": case "navigation": case "main": return web;
      case "listItem": return "listitem"; case "menuItem": return "menuitem"; case "image": return "img"; case "alertDialog": return "dialog"; case "searchBox": return "searchbox"; case "checkBox": return "checkbox"; case "radioButton": return "radio";
      case "comboBoxSelect": case "comboBoxMenuButton": case "comboBoxGrouping": case "popUpButton": return "combobox";
      default:
    }
    if (n.isEditable()) return "textbox";
    switch (c) {
      case "Button": case "ImageButton": case "FloatingActionButton": return "button";
      case "CheckBox": return "checkbox"; case "RadioButton": return "radio"; case "Switch": case "SwitchCompat": case "ToggleButton": return "switch";
      case "Spinner": return "combobox"; case "SeekBar": return "slider"; case "ProgressBar": return "progressbar"; case "ImageView": case "Image": return "img";
      case "ListView": case "RecyclerView": case "GridView": return "list"; case "WebView": return "webview"; case "TabWidget": return "tablist";
      default:
    }
    if (n.isHeading()) return "heading";
    if (n.getCollectionItemInfo() != null) return "listitem";
    if (c.equals("TextView")) return "text";
    return n.isClickable() && !s(n.getContentDescription()).isEmpty() ? "button" : "";
  }
}
