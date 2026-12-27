package jp.tomk79.anomalyhunt.runner;

import android.app.Activity;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.Paint;
import android.os.Bundle;
import android.view.View;
import android.view.WindowManager;

/** 位置合わせの目印だけの画面。製品のアプリとは別のものです。 */
public class Marker extends Activity {
  static volatile int[] shown;
  @Override protected void onCreate(Bundle b) {
    super.onCreate(b); shown = null;
    getWindow().addFlags(WindowManager.LayoutParams.FLAG_LAYOUT_NO_LIMITS); getWindow().getAttributes().layoutInDisplayCutoutMode = WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES;
    setContentView(new View(this) {
      @Override protected void onDraw(Canvas c) {
        int w = getWidth(), h = getHeight(), dx = w / 12, dy = h / 8; Paint p = new Paint(); p.setColor(Color.MAGENTA);
        c.drawColor(Color.WHITE); c.drawRect(dx, dy, w - dx, h - dy, p); int[] at = new int[2]; getLocationOnScreen(at);
        android.graphics.Point s = new android.graphics.Point(); getDisplay().getRealSize(s); shown = new int[] { at[0] + dx, at[1] + dy, w - dx * 2, h - dy * 2, s.x, s.y };
      }
    });
  }
}
