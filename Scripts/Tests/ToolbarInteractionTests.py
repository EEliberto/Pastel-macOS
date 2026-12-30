"""Exercise the real mode selector in its own macOS 26+ SwiftUI window."""
from pathlib import Path
import subprocess
import tempfile

root = Path(__file__).resolve().parents[2]
app = (root / 'Pastel/PastelApp.swift').read_text()
modes = app[app.index('enum RightPanelMode:'):app.index('struct ContentView: View')]
toolbar = app[app.index('    @ToolbarContentBuilder\n    private var adaptiveMainToolbar'):
              app.index('    private var appBackground:')]
workspace = app[app.index('    private var mainWorkspace:'):
                app.index('    private var activeAppID:')]
split = app[app.index('    private var libraryWorkspace:'):
            app.index('    @ViewBuilder\n    private var searchScrollContent:')]
source = '''import AppKit
import SwiftUI
''' + modes + '''
struct Fixture: View {
    @State private var rightPanel = RightPanelMode.search
    @FocusState private var activeField: Int?
    var versionsWorkspace: some View { Text("Versions") }
    var logsWorkspace: some View { Text("Logs") }
    var appSidebar: some View { ScrollView { Text("Results") }.sidebarHeader(Text("Search")) }
    var downloadLibrarySidebar: some View { ScrollView { Text("Files") }.sidebarHeader(Text("Downloads")) }
    var appHistoryDetailPane: some View { Text("History") }
    var downloadDetailPane: some View { Text("Library") }
    var historyMetadataBar: some View { Text("Metadata") }
    func refreshDownloadedFiles() {}
    func showSettings() {}

    var body: some View {
        mainWorkspace
            .frame(width: 900, height: 420)
            .toolbar { adaptiveMainToolbar }
            .toolbar(removing: .title)
            .task {
                NSApp.setActivationPolicy(.regular)
                NSApp.activate()
                try? await Task.sleep(for: .milliseconds(700))
                testSelector()
            }
    }
''' + toolbar + workspace + split + '''
    func testSelector() {
        func descendants(_ view: NSView) -> [NSView] {
            [view] + view.subviews.flatMap { descendants($0) }
        }
        guard let window = NSApp.windows.first(where: { $0.isVisible && $0.toolbar != nil }),
              let root = window.contentView?.superview,
              let splitView = descendants(root).compactMap({ $0 as? NSSplitView }).first,
              let control = descendants(root).compactMap({ $0 as? NSSegmentedControl }).first
        else { fatalError("Native selector or split view missing") }
        let sidebars = descendants(splitView).compactMap { $0 as? NSScrollView }
        precondition(sidebars.count == 2)
        func checkLayout() {
            let current = descendants(root)
            precondition(current.contains { $0 === control })
            precondition(control.cell is MainModeCell)
            precondition(control.cell?.responds(to: #selector(NSResponder.mouseEntered(with:))) == true)
            precondition(current.contains { $0 === splitView })
            precondition(sidebars.allSatisfy { original in current.contains { $0 === original } })
            precondition(control.bounds.width >= control.intrinsicContentSize.width + 31)
        }
        checkLayout()
        precondition(control.segmentCount == 2 && control.selectedSegment == 0)
        for (index, mode) in RightPanelMode.allCases.enumerated() {
            precondition(control.label(forSegment: index) == mode.title)
            precondition(control.image(forSegment: index) != nil)
        }
        func post(_ type: NSEvent.EventType, _ fraction: CGFloat) {
            let rect = control.convert(control.bounds, to: nil)
            let point = NSPoint(x: rect.minX + rect.width * fraction, y: rect.midY)
            let event = NSEvent.mouseEvent(with: type, location: point, modifierFlags: [],
                timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: window.windowNumber,
                context: nil, eventNumber: 0, clickCount: 1, pressure: 1)!
            NSApp.postEvent(event, atStart: false)
        }
        // AppKit runs a nested tracking loop while a segment is pressed.
        func after(_ seconds: Double, _ body: @escaping @MainActor () -> Void) {
            let timer = Timer(timeInterval: seconds, repeats: false) { _ in
                MainActor.assumeIsolated { body() }
            }
            RunLoop.main.add(timer, forMode: .common)
        }
        window.makeKeyAndOrderFront(nil)
        after(0.2) { post(.leftMouseDown, 0.25) }
        for n in 1...10 {
            after(0.2 + Double(n) * 0.04) { post(.leftMouseDragged, 0.25 + CGFloat(n) / 20) }
        }
        after(0.65) { post(.leftMouseUp, 0.75) }
        after(1.0) {
            precondition(control.selectedSegment == 1, "AppKit did not select Downloads on drag")
            precondition(rightPanel == .download, "Selection did not reach the workspace")
            checkLayout()
            post(.leftMouseDown, 0.25)
            post(.leftMouseUp, 0.25)
        }
        after(1.3) {
            precondition(control.selectedSegment == 0 && rightPanel == .search)
            checkLayout()
            rightPanel = .download
        }
        after(1.6) {
            precondition(control.selectedSegment == 1)
            checkLayout()
            print("PASS: native toolbar spacing, symbols, drag, click, programmatic selection and stable split panes")
            exit(0)
        }
    }
}

@main struct TestApp: App {
    var body: some Scene {
        Window("Pastel toolbar test", id: "main") { Fixture() }
            .windowStyle(.hiddenTitleBar)
            .windowBackgroundDragBehavior(.disabled)
    }
}
'''
with tempfile.TemporaryDirectory(prefix='pastel-toolbar-test-') as directory:
    path = Path(directory)
    (path / 'test.swift').write_text(source)
    subprocess.run(['xcrun', 'swiftc', '-parse-as-library', '-swift-version', '6',
                    '-target', 'arm64-apple-macos26.0', str(path / 'test.swift'),
                    '-o', str(path / 'test')], check=True)
    subprocess.run([str(path / 'test')], check=True, timeout=15)
