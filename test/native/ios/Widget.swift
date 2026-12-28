import SwiftUI
import WidgetKit

struct Now: TimelineEntry { let date: Date }
struct Source: TimelineProvider {
  func placeholder(in _: Context) -> Now { Now(date: .now) }
  func getSnapshot(in _: Context, completion: @escaping (Now) -> Void) { completion(Now(date: .now)) }
  func getTimeline(in _: Context, completion: @escaping (Timeline<Now>) -> Void) { completion(Timeline(entries: [Now(date: .now)], policy: .never)) }
}
@main struct Entrance: Widget {
  var body: some WidgetConfiguration {
    StaticConfiguration(kind: "entrance", provider: Source()) { _ in Text("メモの入口").containerBackground(.white, for: .widget).widgetURL(URL(string: "ahfixture://widget")) }
      .configurationDisplayName("メモの入口").supportedFamilies([.systemSmall])
  }
}
