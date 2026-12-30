"""Exercise production Swift transfer and scheduling with a local HTTP fixture."""
import http.server, threading, tempfile, subprocess, pathlib, time, json
ROOT = pathlib.Path(__file__).resolve().parents[2]
BODY = bytes(range(256)) * 8192
requests = []
class Handler(http.server.BaseHTTPRequestHandler):
    def log_message(self, *_): pass
    def do_GET(self):
        start = int(self.headers.get('Range', 'bytes=0-').split('=')[1].split('-')[0])
        requests.append((self.path, start, self.headers.get('If-Range')))
        if self.path == '/blocked': time.sleep(2)
        if self.path == '/ignore': start = 0
        if start >= len(BODY):
            self.send_response(416); self.send_header('Content-Range', f'bytes */{len(BODY)}')
            self.end_headers(); return
        self.send_response(206 if start else 200)
        if start: self.send_header('Content-Range', f'bytes {start}-{len(BODY)-1}/{len(BODY)}')
        self.send_header('Content-Length', str(len(BODY)-start))
        self.send_header('ETag', '"fixture-v1"')
        self.end_headers()
        try:
            for offset in range(start, len(BODY), 16384):
                self.wfile.write(BODY[offset:offset+16384]); self.wfile.flush()
                if self.path == '/slow': time.sleep(.01)
        except (BrokenPipeError, ConnectionResetError): pass
server = http.server.ThreadingHTTPServer(('127.0.0.1', 0), Handler)
threading.Thread(target=server.serve_forever, daemon=True).start()
harness = r'''
import Foundation
actor Counter {
 var count = 0, peak = 0
 var restricted = false
 func restrict() { restricted = true }
 func enter() { count += 1; peak = max(peak, count); if restricted { precondition(count <= 1) } }
 func leave() { count -= 1 }
}
@main struct Test {
 static func main() async throws {
  let root = URL(fileURLWithPath: CommandLine.arguments[1])
  let base = URL(string: CommandLine.arguments[2])!
  // Use a local worker that waits for phase delivery before returning JSON.
  // Buffering until process exit would leave the UI stuck on one status.
  let worker = #"""
  cat >/dev/null
  printf '@@IPA:phase=authen'
  sleep 0.05
  printf 'ticating\n@@IPA:phase=unknown\n@@IPA:phase=authorizing\n'
  for i in {1..100}; do
    if test -f signing-in && test -f authorizing; then
      echo '{"ok":false,"code":"NEEDS_2FA","message":"test challenge"}'
      exit 1
    fi
    sleep 0.02
  done
  echo '{"ok":false,"code":"PHASE_TIMEOUT","message":"missing live phase"}'
  """#
  try worker.write(to:root.appendingPathComponent("main.js"),atomically:true,encoding:.utf8)
  let input = Data(#"{"code":"123456","sessionKey":"test"}"#.utf8)
  let spec = NativeDownloadSpec(id:"phase",directory:root,workspace:root,
    node:URL(fileURLWithPath:"/bin/bash"),project:root,environment:["PATH":"/bin:/usr/bin"],
    credentials:input,email:"test@example.invalid",removeUpdates:false)
  let refreshed = try JSONDecoder().decode([String:String].self,from:spec.credentialsForRefresh())
  precondition(refreshed == ["sessionKey":"test"])
  do {
    _ = try await NativeDownloadEngine.shared.run(spec) { event in
      let marker: String
      switch event {
      case .waiting, .preparing: return
      case .authenticating: marker = "signing-in"
      case .authorizing: marker = "authorizing"
      default: preconditionFailure("unexpected phase")
      }
      _ = FileManager.default.createFile(atPath:root.appendingPathComponent(marker).path,contents:nil)
    }
    fatalError("missing challenge")
  } catch let error as NativeDownloadError {
    precondition(error.code == "NEEDS_2FA", error.code)
  }
  print("PASS: live split and combined helper phases, verification challenge and single-use code")
  let expected = try Data(contentsOf: root.appendingPathComponent("expected"))
  let raw = root.appendingPathComponent("raw")
  let first = Task { try await NativeFileTransfer(destination:raw) { _,_ in }.run(url:base.appendingPathComponent("slow")) }
  try await Task.sleep(for:.milliseconds(200)); first.cancel()
  do { try await first.value; fatalError("cancel did not stop transfer") } catch is CancellationError {} 
  let partial = try Data(contentsOf:raw)
  precondition(!partial.isEmpty && partial.count < expected.count)
  try await NativeFileTransfer(destination:raw) { _,_ in }.run(url:base.appendingPathComponent("slow"))
  let complete = try Data(contentsOf:raw); precondition(complete == expected)
  // A completed partial returns 416 and must not be deleted/redownloaded.
  try await NativeFileTransfer(destination:raw) { _,_ in }.run(url:base.appendingPathComponent("slow"))
  try partial.write(to:raw)
  try await NativeFileTransfer(destination:raw) { _,_ in }.run(url:base.appendingPathComponent("ignore"))
  let ignored = try Data(contentsOf:raw); precondition(ignored == expected)
  print("PASS: pause closes writer; Range+If-Range resume; complete 416; ignored Range restarts safely")
  let pool = DownloadPermitPool(limit:3), counter = Counter()
  try await withThrowingTaskGroup(of:Void.self) { group in
   for _ in 0..<12 { group.addTask {
    try await pool.withPermit {
     await counter.enter(); try await Task.sleep(for:.milliseconds(30)); await counter.leave()
    }
   }}
   try await group.waitForAll()
  }
  let peak = await counter.peak; precondition(peak == 3)
  let adjustable = DownloadPermitPool(limit:1), adjusted = Counter()
  let work = (0..<8).map { _ in Task {
    try await adjustable.withPermit {
      await adjusted.enter(); try await Task.sleep(for:.milliseconds(250)); await adjusted.leave()
    }
  }}
  try await Task.sleep(for:.milliseconds(40))
  let initial = await adjusted.count; precondition(initial == 1)
  await adjustable.setLimit(4)
  try await Task.sleep(for:.milliseconds(40))
  let expanded = await adjusted.count; precondition(expanded == 4)
  await adjustable.setLimit(1)
  await adjusted.restrict()
  for task in work { try await task.value }
  print("PASS: live concurrency increase and decrease preserve active transfers")
  precondition(NativeDownloadFilename.make(name:"支付宝",version:"10.8.1",fallback:"123.ipa",removeUpdates:false)=="支付宝_10.8.1.ipa")
  precondition(NativeDownloadFilename.make(name:"../App:Test",version:"1/2",fallback:"123.ipa",removeUpdates:true)=="_App_Test_1_2_no-update.ipa")
  precondition(NativeDownloadFilename.make(name:"",version:"",fallback:"123_1.ipa",removeUpdates:false)=="123_1.ipa")
  let longName = NativeDownloadFilename.make(name:String(repeating:"测",count:200),version:"1",fallback:"123.ipa",removeUpdates:true)
  precondition(longName.utf8.count < 255)
  print("PASS: readable, sanitized and bounded filenames")
  let gate = DownloadPermitPool(limit:1)
  let owner = Task { try await gate.withPermit { try await Task.sleep(for:.milliseconds(300)) } }
  try await Task.sleep(for:.milliseconds(30))
  let queued = Task<Void, Error> { try await gate.withPermit { () -> Void in preconditionFailure("cancelled queued task started") } }
  try await Task.sleep(for:.milliseconds(30)); queued.cancel()
  do { try await queued.value; fatalError("queued cancellation missing") } catch is CancellationError {}
  try await owner.value
  try await gate.withPermit { () }
  print("PASS: bounded concurrency, queued cancellation, no permit leaks")
  let blocked = Task { try await pool.withPermit { try await NativeFileTransfer(destination:root.appendingPathComponent("blocked")) { _,_ in }.run(url:base.appendingPathComponent("blocked")) } }
  try await Task.sleep(for:.milliseconds(40))
  let begin = Date()
  try await pool.withPermit { try await NativeFileTransfer(destination:root.appendingPathComponent("fast")) { _,_ in }.run(url:base.appendingPathComponent("fast")) }
  precondition(Date().timeIntervalSince(begin) < 1.5)
  try await blocked.value
  print("PASS: stalled transfer does not block another download")
 }
}
'''
try:
    with tempfile.TemporaryDirectory(prefix='pastel-native-test-') as d:
        folder = pathlib.Path(d); (folder/'expected').write_bytes(BODY); (folder/'test.swift').write_text(harness)
        subprocess.run(['xcrun','swiftc','-swift-version','6','-strict-concurrency=complete','-parse-as-library',str(ROOT/'Pastel/NativeDownloadEngine.swift'),str(folder/'test.swift'),'-o',str(folder/'test')],check=True)
        subprocess.run([str(folder/'test'),d,f'http://127.0.0.1:{server.server_port}'],check=True,timeout=30)
    assert any(path == '/slow' and 0 < start < len(BODY) and validator == '"fixture-v1"' for path,start,validator in requests)
finally:
    server.shutdown(); server.server_close()
