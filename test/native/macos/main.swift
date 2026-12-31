import AppKit
import WebKit

// Tauri と同じく、WKWebView に画面を映し、確認には OS のダイアログを使うアプリ
final class Bridge: NSObject, WKScriptMessageHandlerWithReply {
  @MainActor func userContentController(_ c: WKUserContentController, didReceive m: WKScriptMessage) async -> (Any?, String?) {
    let a = NSAlert(); a.messageText = "「\(m.body)」を削除しますか"; a.addButton(withTitle: "削除する"); a.addButton(withTitle: "やめる")
    return (await a.beginSheetModal(for: m.webView!.window!) == .alertFirstButtonReturn, nil)
  }
}
let page = """
<!doctype html><html lang="ja"><meta charset="utf-8"><style>body{font:16px sans-serif;margin:24px}li{margin:8px 0}</style><h1>メモ帳</h1><p>場所: ホーム</p><div id="g" role="img" aria-label="緑の四角" style="width:160px;height:80px;background:#090;-webkit-user-select:none;user-select:none"></div><p id="mv">動き: なし</p>
<label>メモの内容 <input id="i" placeholder="メモの内容"></label> <button id="b">追加</button><ul id="l"></ul><p id="c"></p>
<label><input type="checkbox" id="n">知らせる</label><p id="nt">知らせません</p><select id="color" aria-label="色"><option>青<option>赤<option>緑</select><p id="ct">いまの色: 青</p><p id="pc">暗証は 0 文字</p><label>暗証 <input type="password" id="pin"></label><p id="sc">選んだ札: 0</p><div id="cards" style="overflow-x:auto;white-space:nowrap;width:400px"></div><p id="lc"></p><label>長い文 <textarea id="lo" rows="3"></textarea></label><div id="rows"></div>
<script>const $=(x)=>document.getElementById(x);const read=()=>JSON.parse(localStorage.notes??'["本を返す","電球を買う"]');const save=(n)=>{localStorage.notes=JSON.stringify(n);show()};
const show=()=>{$('l').replaceChildren(...read().map((t)=>{const li=document.createElement('li');li.textContent=t+' ';const b=document.createElement('button');b.textContent='削除';b.onclick=async()=>{if(await webkit.messageHandlers.ask.postMessage(t))save(read().filter((x)=>x!==t))};li.append(b);return li}));$('c').textContent=read().length+' 件'};
$('b').onclick=()=>{save([$('i').value,...read()]);$('i').value=''};$('n').onchange=()=>{$('nt').textContent=$('n').checked?'知らせます':'知らせません'};$('color').onchange=()=>{$('ct').textContent='いまの色: '+$('color').value};
for(let i=1;i<21;i++)$('cards').append(Object.assign(document.createElement('button'),{textContent:'札 '+i,onclick:()=>{$('sc').textContent='選んだ札: '+i}}));
$('lo').value=Array.from({length:30},(_,i)=>(i+1)+'行目の長い文').join('\\n');$('lo').oninput=()=>{$('lc').textContent='長い文は '+$('lo').value.length+' 文字'};$('lo').oninput();
{const g=$('g'),say=(x)=>{$('mv').textContent='動き: '+x};let a,top;g.ondblclick=()=>say('二度');g.onmouseenter=()=>{if(!a)say('重なった')};g.oncontextmenu=(e)=>{e.preventDefault();say('右クリック')};g.onmousedown=(e)=>{if(e.button)return;a=[e.clientX,e.clientY];top=e.clientY};onmousemove=(e)=>{if(a)top=Math.min(top,e.clientY)};onmouseup=(e)=>{if(!a)return;const x=e.clientX-a[0],y=e.clientY-a[1],t=a[1]-top;a=undefined;if(Math.abs(x)>20||Math.abs(y)>20)say(t>20&&Math.abs(y)<20?'山形':Math.abs(x)>Math.abs(y)?x<0?'左':'右':y<0?'上':'下')}}
$('pin').oninput=()=>{$('pc').textContent='暗証は '+$('pin').value.length+' 文字'};
for(let i=1;i<41;i++)$('rows').append(Object.assign(document.createElement('p'),{textContent:'行 '+i}));show()</script></html>
"""
// ホームフォルダの差し替えに従わず、普段の場所に書くアプリの代わり
if let to = ProcessInfo.processInfo.environment["AH_ELSEWHERE"] { try? FileManager.default.createDirectory(atPath: to, withIntermediateDirectories: true); try? "x".write(toFile: to + "/new.txt", atomically: true, encoding: .utf8) }
let app = NSApplication.shared; app.setActivationPolicy(.regular)
let menu = NSMenu(); let item = NSMenuItem(); menu.addItem(item); let sub = NSMenu(); sub.addItem(withTitle: "終了", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q"); item.submenu = sub; app.mainMenu = menu
let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 560, height: 620), styleMask: [.titled, .closable, .resizable], backing: .buffered, defer: false); window.title = "Fixture"
let conf = WKWebViewConfiguration(); conf.userContentController.addScriptMessageHandler(Bridge(), contentWorld: .page, name: "ask")
let web = WKWebView(frame: .zero, configuration: conf); window.contentView = web; web.loadHTMLString(page, baseURL: URL(string: "https://fixture.example/")); window.makeKeyAndOrderFront(nil); app.activate(); app.run()
