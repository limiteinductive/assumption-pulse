import AVFoundation
import Foundation
import Speech

// Disable stdout buffering so streaming JSON lines reach the parent process immediately.
setbuf(stdout, nil)
setbuf(stderr, nil)

func emitJson(_ text: String, isFinal: Bool) {
  let payload: [String: Any] = ["text": text, "final": isFinal]
  if let data = try? JSONSerialization.data(withJSONObject: payload),
     let line = String(data: data, encoding: .utf8) {
    print(line)
  }
}

func fail(_ message: String) -> Never {
  fputs("ERR: \(message)\n", stderr)
  exit(1)
}

guard let recognizer = SFSpeechRecognizer(locale: Locale.current) ?? SFSpeechRecognizer(locale: Locale(identifier: "en-US")) else {
  fail("Speech recognizer unavailable for this locale.")
}

if !recognizer.isAvailable {
  fail("Speech recognizer is currently unavailable.")
}

let speechGroup = DispatchGroup()
var speechAuthStatus: SFSpeechRecognizerAuthorizationStatus = .notDetermined
speechGroup.enter()
SFSpeechRecognizer.requestAuthorization { status in
  speechAuthStatus = status
  speechGroup.leave()
}
speechGroup.wait()

guard speechAuthStatus == .authorized else {
  fail("Speech Recognition permission not granted (check System Settings → Privacy & Security → Speech Recognition).")
}

let micGroup = DispatchGroup()
var micGranted = false
micGroup.enter()
AVCaptureDevice.requestAccess(for: .audio) { granted in
  micGranted = granted
  micGroup.leave()
}
micGroup.wait()

guard micGranted else {
  fail("Microphone permission not granted (check System Settings → Privacy & Security → Microphone).")
}

let audioEngine = AVAudioEngine()
let request = SFSpeechAudioBufferRecognitionRequest()
request.shouldReportPartialResults = true
if recognizer.supportsOnDeviceRecognition {
  request.requiresOnDeviceRecognition = true
}

let inputNode = audioEngine.inputNode
let recordingFormat = inputNode.outputFormat(forBus: 0)
guard recordingFormat.sampleRate > 0 && recordingFormat.channelCount > 0 else {
  fail("No active microphone input device found.")
}

inputNode.installTap(onBus: 0, bufferSize: 1024, format: recordingFormat) { buffer, _ in
  request.append(buffer)
}

audioEngine.prepare()
do {
  try audioEngine.start()
} catch {
  fail("Could not start audio engine: \(error.localizedDescription)")
}

var lastEmitted = ""
let task = recognizer.recognitionTask(with: request) { result, error in
  if let result = result {
    let text = result.bestTranscription.formattedString
    if text != lastEmitted || result.isFinal {
      lastEmitted = text
      emitJson(text, isFinal: result.isFinal)
    }
    if result.isFinal {
      audioEngine.stop()
      inputNode.removeTap(onBus: 0)
      exit(0)
    }
  }
  if let error = error {
    // Normal cancellation/stop errors should exit cleanly if we already emitted text.
    let nsErr = error as NSError
    if nsErr.code == 216 || nsErr.code == 203 || nsErr.code == 1110 {
      exit(0)
    }
    fail(error.localizedDescription)
  }
}

signal(SIGTERM, SIG_IGN)
signal(SIGINT, SIG_IGN)
let termSource = DispatchSource.makeSignalSource(signal: SIGTERM, queue: .main)
let intSource = DispatchSource.makeSignalSource(signal: SIGINT, queue: .main)

let shutdown: () -> Void = {
  audioEngine.stop()
  inputNode.removeTap(onBus: 0)
  request.endAudio()
  DispatchQueue.main.asyncAfter(deadline: .now() + 0.15) {
    task.cancel()
    exit(0)
  }
}
termSource.setEventHandler(handler: shutdown)
intSource.setEventHandler(handler: shutdown)
termSource.resume()
intSource.resume()

fputs("READY\n", stderr)
RunLoop.main.run()
