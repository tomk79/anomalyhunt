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
    View green = new View(this); green.setBackgroundColor(0xff009900); green.setContentDescription("緑の四角"); all.addView(green, new LinearLayout.LayoutParams(320, 160));
    LinearLayout r = row(all); EditText e = new EditText(this); e.setHint("メモの内容"); e.setSingleLine(true); r.addView(e, new LinearLayout.LayoutParams(0, -2, 1)); button(r, "追加", () -> { List<String> a = notes(); a.add(0, e.getText().toString()); e.setText(""); save(a); });
    list = new LinearLayout(this); list.setOrientation(LinearLayout.VERTICAL); all.addView(list); count = text(all, "");
    Switch s = new Switch(this); s.setText("知らせる"); all.addView(s); TextView st = text(all, "知らせません"); s.setOnCheckedChangeListener((v, on) -> st.setText(on ? "知らせます" : "知らせません"));
    Spinner c = new Spinner(this); String[] colors = { "青", "赤", "緑" }; c.setAdapter(new ArrayAdapter<>(this, android.R.layout.simple_spinner_dropdown_item, colors)); all.addView(c);
    c.setAccessibilityDelegate(new View.AccessibilityDelegate() { @Override public void onInitializeAccessibilityNodeInfo(View h, AccessibilityNodeInfo i) { super.onInitializeAccessibilityNodeInfo(h, i); i.setViewIdResourceName("jp.tomk79.anomalyhunt.fixture:id/color"); } });
    TextView ct = text(all, ""); c.setOnItemSelectedListener(new AdapterView.OnItemSelectedListener() { public void onItemSelected(AdapterView<?> p, View v, int i, long id) { ct.setText("いまの色: " + colors[i]); } public void onNothingSelected(AdapterView<?> p) {} });
    button(all, "許可を求める", () -> requestPermissions(new String[] { "android.permission.POST_NOTIFICATIONS" }, 1)); permission = text(all, "許可の状態: 未確認");
    for (int i = 1; i <= 40; i++) text(all, "行 " + i);
    show(); link(getIntent());
  }
  private void link(Intent i) { if (i.getData() != null) place.setText("場所: " + i.getData().getHost()); }
  @Override protected void onNewIntent(Intent i) { super.onNewIntent(i); link(i); }
  @Override public void onRequestPermissionsResult(int q, String[] p, int[] r) { permission.setText("許可の状態: " + (r.length > 0 && r[0] == 0 ? "許可" : "拒否")); }
}
