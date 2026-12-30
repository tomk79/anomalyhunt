package jp.tomk79.anomalyhunt.fixture;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.Intent;
import android.content.SharedPreferences;
import android.os.Bundle;
import android.view.View;
import android.view.ViewGroup;
import android.view.accessibility.AccessibilityNodeInfo;
import android.widget.*;
import java.util.*;

public class Main extends Activity {
  private SharedPreferences saved; private LinearLayout list; private TextView count, place, permission;
  private List<String> notes() { String s = saved.getString("notes", "本を返す\n電球を買う"); return s.isEmpty() ? new ArrayList<>() : new ArrayList<>(Arrays.asList(s.split("\n"))); }
  private void save(List<String> n) { saved.edit().putString("notes", String.join("\n", n)).commit(); show(); }
  private TextView text(ViewGroup to, String s) { TextView v = new TextView(this); v.setText(s); v.setTextSize(18); v.setPadding(0, 16, 0, 16); to.addView(v); return v; }
  private Button button(ViewGroup to, String s, Runnable f) { Button b = new Button(this); b.setText(s); b.setAllCaps(false); b.setOnClickListener(x -> f.run()); to.addView(b); return b; }
  private LinearLayout row(ViewGroup to) { LinearLayout r = new LinearLayout(this); to.addView(r); return r; }
  private void show() {
    list.removeAllViews();
    for (String n : notes()) {
      LinearLayout r = row(list);
      r.setAccessibilityDelegate(new View.AccessibilityDelegate() { @Override public void onInitializeAccessibilityNodeInfo(View h, AccessibilityNodeInfo i) { super.onInitializeAccessibilityNodeInfo(h, i); i.setCollectionItemInfo(AccessibilityNodeInfo.CollectionItemInfo.obtain(0, 1, 0, 1, false)); } });
      text(r, n); button(r, "削除", () -> new AlertDialog.Builder(this).setMessage("「" + n + "」を削除しますか").setPositiveButton("削除する", (d, w) -> { List<String> a = notes(); a.remove(n); save(a); }).setNegativeButton("やめる", null).show());
    }
    count.setText(notes().size() + " 件");
  }
  @Override protected void onCreate(Bundle b) {
    super.onCreate(b); saved = getSharedPreferences("app", 0);
    ScrollView scroll = new ScrollView(this); LinearLayout all = new LinearLayout(this); all.setOrientation(LinearLayout.VERTICAL); all.setPadding(48, 160, 48, 160); scroll.addView(all); setContentView(scroll);
    TextView title = text(all, "メモ帳"); title.setAccessibilityHeading(true); place = text(all, "場所: ホーム");
    View green = new View(this); green.setBackgroundColor(0xff009900); green.setContentDescription("緑の四角"); all.addView(green, new LinearLayout.LayoutParams(320, 160)); TextView moved = text(all, "動き: なし");
    // 触った動きを、画面に出す。二度押しは、間の短い2回とみなす
    green.setOnTouchListener(new View.OnTouchListener() { float x0, y0, top; long last; public boolean onTouch(View v, android.view.MotionEvent e) { if (e.getToolType(0) != android.view.MotionEvent.TOOL_TYPE_FINGER) return true; /* 手描きの画面のように、指だけを受け付ける */
      v.getParent().requestDisallowInterceptTouchEvent(true); if (e.getAction() == 0) { x0 = e.getX(); y0 = e.getY(); top = y0; } top = Math.min(top, e.getY()); if (e.getAction() != 1) return true;
      float dx = e.getX() - x0, dy = e.getY() - y0; boolean far = Math.abs(dx) > 40 || Math.abs(dy) > 40; if (far) moved.setText("動き: " + (y0 - top > 40 && Math.abs(dy) < 40 ? "山形" : Math.abs(dx) > Math.abs(dy) ? dx < 0 ? "左" : "右" : dy < 0 ? "上" : "下"));
      else { if (e.getEventTime() - last < 400) moved.setText("動き: 二度"); last = e.getEventTime(); } return true; } });
    LinearLayout r = row(all); EditText e = new EditText(this); e.setHint("メモの内容"); e.setSingleLine(true); r.addView(e, new LinearLayout.LayoutParams(0, -2, 1)); button(r, "追加", () -> { List<String> a = notes(); a.add(0, e.getText().toString()); e.setText(""); save(a); });
    list = new LinearLayout(this); list.setOrientation(LinearLayout.VERTICAL); all.addView(list); count = text(all, "");
    Switch s = new Switch(this); s.setText("知らせる"); all.addView(s); TextView st = text(all, "知らせません"); s.setOnCheckedChangeListener((v, on) -> st.setText(on ? "知らせます" : "知らせません"));
    Spinner c = new Spinner(this); String[] colors = { "青", "赤", "緑" }; c.setAdapter(new ArrayAdapter<>(this, android.R.layout.simple_spinner_dropdown_item, colors)); all.addView(c);
    c.setAccessibilityDelegate(new View.AccessibilityDelegate() { @Override public void onInitializeAccessibilityNodeInfo(View h, AccessibilityNodeInfo i) { super.onInitializeAccessibilityNodeInfo(h, i); i.setViewIdResourceName("jp.tomk79.anomalyhunt.fixture:id/color"); } });
    TextView ct = text(all, ""); c.setOnItemSelectedListener(new AdapterView.OnItemSelectedListener() { public void onItemSelected(AdapterView<?> p, View v, int i, long id) { ct.setText("いまの色: " + colors[i]); } public void onNothingSelected(AdapterView<?> p) {} });
    button(all, "許可を求める", () -> requestPermissions(new String[] { "android.permission.POST_NOTIFICATIONS" }, 1)); permission = text(all, "許可の状態: 未確認");
    TextView pc = text(all, "暗証は 0 文字"); EditText pin = new EditText(this); pin.setHint("暗証"); pin.setInputType(android.text.InputType.TYPE_CLASS_TEXT | android.text.InputType.TYPE_TEXT_VARIATION_PASSWORD); all.addView(pin, new LinearLayout.LayoutParams(-1, -2));
    pin.addTextChangedListener(new android.text.TextWatcher() { public void beforeTextChanged(CharSequence q, int a, int c, int d) {} public void onTextChanged(CharSequence q, int a, int c, int d) { pc.setText("暗証は " + q.length() + " 文字"); } public void afterTextChanged(android.text.Editable q) {} });
    TextView ch = text(all, "選んだ札: 0"); HorizontalScrollView hs = new HorizontalScrollView(this); all.addView(hs); LinearLayout hr = row(hs); for (int i = 1; i <= 20; i++) { int k = i; button(hr, "札 " + i, () -> ch.setText("選んだ札: " + k)); }
    StringBuilder b30 = new StringBuilder(); for (int i = 1; i <= 30; i++) b30.append(i > 1 ? "\n" : "").append(i).append("行目の長い文");
    TextView lc = text(all, "長い文は " + b30.length() + " 文字"); EditText lo = new EditText(this); lo.setHint("長い文"); lo.setText(b30); lo.setMaxLines(3); all.addView(lo, new LinearLayout.LayoutParams(-1, -2));
    lo.addTextChangedListener(new android.text.TextWatcher() { public void beforeTextChanged(CharSequence q, int a, int c, int d) {} public void onTextChanged(CharSequence q, int a, int c, int d) { lc.setText("長い文は " + q.length() + " 文字"); } public void afterTextChanged(android.text.Editable q) {} });
    for (int i = 1; i <= 40; i++) text(all, "行 " + i);
    show(); link(getIntent());
  }
  private void link(Intent i) { if (i.getData() != null) place.setText("場所: " + i.getData().getHost()); }
  @Override protected void onNewIntent(Intent i) { super.onNewIntent(i); link(i); }
  @Override public void onRequestPermissionsResult(int q, String[] p, int[] r) { permission.setText("許可の状態: " + (r.length > 0 && r[0] == 0 ? "許可" : "拒否")); }
}
