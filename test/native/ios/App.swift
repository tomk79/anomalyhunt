import SwiftUI
import UserNotifications

@main struct FixtureApp: App { var body: some Scene { WindowGroup { Notes() } } }
struct Notes: View {
  @AppStorage("notes") private var saved = "本を返す\n電球を買う"
  @State private var text = ""; @State private var asking: String?; @State private var on = false; @State private var color = "青"; @State private var place = "ホーム"
  @State private var permission = "未確認"
  private var notes: [String] { saved.isEmpty ? [] : saved.components(separatedBy: "\n") }
  var body: some View {
    List {
      Text("メモ帳").font(.title).accessibilityAddTraits(.isHeader)
      Text("場所: \(place)")
      HStack { Color(red: 0, green: 0.6, blue: 0).frame(width: 120, height: 60).accessibilityElement().accessibilityLabel("緑の四角"); Spacer(); Text("印") }
      HStack { TextField("メモの内容", text: $text); Button("追加") { saved = ([text] + notes).joined(separator: "\n"); text = "" }.buttonStyle(.borderless) }
      ForEach(notes, id: \.self) { n in HStack { Text(n); Spacer(); Button("削除") { asking = n }.buttonStyle(.borderless) } }
      Text("\(notes.count) 件")
      Toggle("知らせる", isOn: $on); Text(on ? "知らせます" : "知らせません")
      Picker("色", selection: $color) { ForEach(["青", "赤", "緑"], id: \.self) { Text($0) } }.accessibilityIdentifier("color"); Text("いまの色: \(color)")
      Button("許可を求める") { UNUserNotificationCenter.current().requestAuthorization(options: [.alert]) { ok, _ in DispatchQueue.main.async { permission = ok ? "許可" : "拒否" } } }; Text("許可の状態: \(permission)")
      ForEach(1..<41) { Text("行 \($0)") }
    }
    .alert("「\(asking ?? "")」を削除しますか", isPresented: Binding(get: { asking != nil }, set: { if !$0 { asking = nil } }), presenting: asking) { n in
      Button("削除する", role: .destructive) { saved = notes.filter { $0 != n }.joined(separator: "\n") }; Button("やめる", role: .cancel) {}
    }
    .onOpenURL { place = $0.host() ?? "" }
  }
}
