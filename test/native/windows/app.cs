// Tauri と同じく、WebView2 に画面を映し、確認には OS のダイアログを使うアプリ。画面は macOS のもの（../macos/main.swift）と同じ
using System;
using System.Drawing;
using System.IO;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

static class Fixture
{
    const string Shim = "window.webkit={messageHandlers:{ask:{postMessage:(t)=>new Promise((r)=>{const id=String(Math.random());const on=(e)=>{if(e.data.id!==id)return;chrome.webview.removeEventListener('message',on);r(e.data.ok)};chrome.webview.addEventListener('message',on);chrome.webview.postMessage(id+' '+t)})}}}";

    static bool Ask(Form owner, string text)
    {
        using (var d = new Form { Text = "確認", ClientSize = new Size(360, 120), FormBorderStyle = FormBorderStyle.FixedDialog, StartPosition = FormStartPosition.CenterParent, MinimizeBox = false, MaximizeBox = false, ShowInTaskbar = false })
        {
            var yes = new Button { Text = "削除する", DialogResult = DialogResult.OK, Location = new Point(140, 76), Size = new Size(96, 30) }; var no = new Button { Text = "やめる", DialogResult = DialogResult.Cancel, Location = new Point(246, 76), Size = new Size(96, 30) };
            d.Controls.Add(new Label { Text = "「" + text + "」を削除しますか", Location = new Point(18, 22), AutoSize = true }); d.Controls.Add(yes); d.Controls.Add(no); d.CancelButton = no;
            return d.ShowDialog(owner) == DialogResult.OK;
        }
    }

    [STAThread]
    static void Main()
    {
        // ホームフォルダの差し替えに従わず、普段の場所に書くアプリの代わり
        var elsewhere = Environment.GetEnvironmentVariable("AH_ELSEWHERE"); if (!string.IsNullOrEmpty(elsewhere)) { Directory.CreateDirectory(elsewhere); File.WriteAllText(Path.Combine(elsewhere, "new.txt"), "x"); }
        Application.EnableVisualStyles();
        var here = AppDomain.CurrentDomain.BaseDirectory; var window = new Form { Text = "Fixture", ClientSize = new Size(560, 620), StartPosition = FormStartPosition.CenterScreen };
        var web = new WebView2 { Dock = DockStyle.Fill }; var bar = new MenuStrip(); var top = new ToolStripMenuItem("メモ");
        top.DropDownItems.Add("例を足す", null, async delegate { await web.CoreWebView2.ExecuteScriptAsync("save(['メニューから',...read()])"); }); top.DropDownItems.Add("終了", null, delegate { window.Close(); });
        bar.Items.Add(top); window.Controls.Add(web); window.Controls.Add(bar); window.MainMenuStrip = bar;
        window.Load += async delegate
        {
            // 多くのアプリと同じように、保存場所は OS に尋ねる
            var data = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData, Environment.SpecialFolderOption.DoNotVerify), "jp.tomk79.anomalyhunt.fixture", "EBWebView");
            await web.EnsureCoreWebView2Async(await CoreWebView2Environment.CreateAsync(null, data));
            await web.CoreWebView2.AddScriptToExecuteOnDocumentCreatedAsync(Shim);
            web.CoreWebView2.WebMessageReceived += (s, e) =>
            {
                var m = e.TryGetWebMessageAsString(); var at = m.IndexOf(' ');
                // 知らせを受けている間にダイアログを開くと、WebView2 が止まる
                window.BeginInvoke(new Action(() => web.CoreWebView2.PostWebMessageAsJson("{\"id\":\"" + m.Substring(0, at) + "\",\"ok\":" + (Ask(window, m.Substring(at + 1)) ? "true" : "false") + "}")));
            };
            web.CoreWebView2.SetVirtualHostNameToFolderMapping("fixture.example", here, CoreWebView2HostResourceAccessKind.Allow);
            web.CoreWebView2.Navigate("https://fixture.example/page.html");
        };
        Application.Run(window);
    }
}
