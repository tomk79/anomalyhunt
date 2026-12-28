package jp.tomk79.anomalyhunt.runner;

import android.inputmethodservice.InputMethodService;
import android.view.inputmethod.InputConnection;

/** 途中の位置に打つ間だけ使うキーボード。画面には何も出しません。 */
public class Keyboard extends InputMethodService {
  private static Keyboard now;
  @Override public void onCreate() { super.onCreate(); now = this; }
  @Override public void onDestroy() { now = null; super.onDestroy(); }
  @Override public boolean onEvaluateFullscreenMode() { return false; }
  /** いまの入力欄とのつながり。文字を受け取る欄がなければ null */
  static InputConnection editor() { return now == null || !now.getCurrentInputStarted() || now.getCurrentInputEditorInfo() == null || now.getCurrentInputEditorInfo().inputType == 0 ? null : now.getCurrentInputConnection(); }
}
