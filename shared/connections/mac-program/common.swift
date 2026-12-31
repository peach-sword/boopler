import Foundation

// What each of the Boopler's own small programs for the Mac does the same. The Mac only lets a program at people's
// calendars, contacts and other programs that says in its own Info.plist what for, so each one is a small app of its
// own. It takes one request as JSON, does it, and answers in JSON. The software starts it anew for each one.
// `build.ts` puts this in front of the program's own file.

/// What didn't work, in words for the AI.
struct Problem: Error {
  let words: String
  init(_ words: String) { self.words = words }
}

#if os(macOS)
/// The Mac would otherwise take whoever started this program for the one who asks. That one can't say what for.
func speakForItself() {
  typealias Responsible = @convention(c) (pid_t) -> pid_t
  typealias Disclaim = @convention(c) (UnsafeMutablePointer<posix_spawnattr_t?>, Int32) -> Int32
  let anywhere = UnsafeMutableRawPointer(bitPattern: -2)
  guard let responsible = dlsym(anywhere, "responsibility_get_pid_responsible_for_pid"),
    let disclaim = dlsym(anywhere, "responsibility_spawnattrs_setdisclaim"),
    unsafeBitCast(responsible, to: Responsible.self)(getpid()) != getpid(),
    let path = Bundle.main.executablePath
  else { return }
  var attributes: posix_spawnattr_t?
  posix_spawnattr_init(&attributes)
  posix_spawnattr_setflags(&attributes, Int16(POSIX_SPAWN_SETEXEC))
  guard unsafeBitCast(disclaim, to: Disclaim.self)(&attributes, 1) == 0 else { return }
  var arguments: [UnsafeMutablePointer<CChar>?] = CommandLine.arguments.map { strdup($0) } + [nil]
  // Takes the place of this one. It only returns if that didn't work.
  posix_spawn(nil, path, nil, &attributes, &arguments, environ)
}
#endif

/// Takes the one request, answers it, and is done.
func serve<Request: Decodable, Answer: Encodable>(
  _ failed: (String) -> Answer, _ answer: (Request) async throws -> Answer
) async throws -> Never {
  #if os(macOS)
    speakForItself()
  #endif
  // The simulator of the iPhone gives a program no input, so the request can also be its argument.
  let input = CommandLine.arguments.dropFirst().first.map { Data($0.utf8) }
    ?? FileHandle.standardInput.readDataToEndOfFile()
  let said: Answer
  do {
    said = try await answer(JSONDecoder().decode(Request.self, from: input))
  } catch let problem as Problem {
    said = failed(problem.words)
  } catch let DecodingError.typeMismatch(_, context) {
    said = failed("\(context.codingPath.last?.stringValue ?? "The request") has a wrong value.")
  } catch {
    said = failed(error.localizedDescription)
  }
  let encoder = JSONEncoder()
  encoder.outputFormatting = [.withoutEscapingSlashes]
  FileHandle.standardOutput.write(try encoder.encode(said) + Data("\n".utf8))
  exit(0)
}
