package jp.tomk79.anomalyhunt.fixture;

import android.app.PendingIntent;
import android.appwidget.*;
import android.content.*;
import android.graphics.Color;
import android.widget.RemoteViews;

/** 押すたびに、数が増えるウィジェット */
public class Widget extends AppWidgetProvider {
  @Override public void onReceive(Context c, Intent i) {
    SharedPreferences s = c.getSharedPreferences("widget", 0); if ("push".equals(i.getAction())) s.edit().putInt("n", s.getInt("n", 0) + 1).commit();
    RemoteViews v = new RemoteViews(c.getPackageName(), android.R.layout.simple_list_item_1); v.setTextViewText(android.R.id.text1, "押した数: " + s.getInt("n", 0)); v.setInt(android.R.id.text1, "setBackgroundColor", Color.WHITE); v.setTextColor(android.R.id.text1, Color.BLACK);
    v.setOnClickPendingIntent(android.R.id.text1, PendingIntent.getBroadcast(c, 0, new Intent(c, Widget.class).setAction("push"), PendingIntent.FLAG_IMMUTABLE));
    AppWidgetManager.getInstance(c).updateAppWidget(new ComponentName(c, Widget.class), v);
  }
}
