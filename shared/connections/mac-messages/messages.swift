import Contacts
#if os(macOS)
  import AppKit
  import Carbon
#endif

// The Boopler's way to send a message with Apple's Messages. It knows whom this Mac has in its contacts, and
// whether there's a chat with somebody. It can't read any message, and doesn't ask for that either.

struct Request: Decodable {
  let `do`: String
  let to, text: String?
  let handles: [String]?
}

struct Way: Encodable {
  let label, to: String
}

struct Person: Encodable {
  let name: String
  let nickname: String?
  let ways: [Way]
}

struct Answer: Encodable {
  var access: String?
  var people: [Person]?
  /// Where this Mac is at home, such as CH. People write their numbers without the country.
  var region: String?
  var chats: [String]?
  /// How it went out: into a chat that was already there, or as the first SMS or iMessage to somebody.
  var sent: String?
  var problem: String?
}

let store = CNContactStore()

func knowsPeople() -> String {
  switch CNContactStore.authorizationStatus(for: .contacts) {
  case .notDetermined: return "not-asked"
  case .denied, .restricted: return "refused"
  default: return "full"
  }
}

/// Everybody on this Mac who has a number or an address. Only the software sees them all, and not the AI.
func people() throws -> [Person] {
  let keys = [
    CNContactFormatter.descriptorForRequiredKeys(for: .fullName), CNContactNicknameKey as NSString,
    CNContactOrganizationNameKey as NSString, CNContactPhoneNumbersKey as NSString,
    CNContactEmailAddressesKey as NSString,
  ]
  // The contacts write their usual labels as "_$!<Mobile>!$_".
  func word(_ label: String?) -> String {
    (label ?? "").replacingOccurrences(of: "_$!<", with: "").replacingOccurrences(of: ">!$_", with: "")
  }
  var found: [Person] = []
  try store.enumerateContacts(with: CNContactFetchRequest(keysToFetch: keys)) { contact, _ in
    let name = CNContactFormatter.string(from: contact, style: .fullName) ?? contact.organizationName
    let ways =
      contact.phoneNumbers.map { Way(label: word($0.label), to: $0.value.stringValue) }
      + contact.emailAddresses.map { Way(label: word($0.label), to: $0.value as String) }
    guard !name.isEmpty, !ways.isEmpty else { return }
    let nickname = contact.nickname.isEmpty ? nil : contact.nickname
    found.append(Person(name: name, nickname: nickname, ways: ways))
  }
  return found
}

#if os(macOS)
  let messages = "com.apple.MobileSMS"

  /// Apple's own commands for Messages. For somebody new, an SMS comes first, because it reaches every phone.
  let commands = """
    on chatWith(theHandle)
      tell application id "\(messages)"
        repeat with kind in {"any", "iMessage", "SMS"}
          try
            return (get chat id ((contents of kind) & ";-;" & theHandle))
          on error number -1728
          end try
        end repeat
      end tell
      return missing value
    end chatWith

    on hasChat(theHandle)
      return my chatWith(theHandle) is not missing value
    end hasChat

    on deliver(theHandle, theText)
      set there to my chatWith(theHandle)
      set how to "chat"
      tell application id "\(messages)"
        if there is missing value then
          set how to "sms"
          set theAccounts to {}
          if theHandle does not contain "@" then set theAccounts to (every account whose service type is SMS and enabled is true)
          if theAccounts is {} then
            set how to "imessage"
            set theAccounts to (every account whose service type is iMessage and enabled is true)
          end if
          if theAccounts is {} then return "signed-out"
          set there to participant theHandle of item 1 of theAccounts
        end if
        try
          with timeout of 15 seconds
            send theText to there
          end timeout
        on error
          return "unsure"
        end try
      end tell
      return how
    end deliver
    """

  struct NotAllowed: Error {}

  func run(_ command: String, _ values: String...) throws -> NSAppleEventDescriptor {
    let list = NSAppleEventDescriptor.list()
    // What somebody says goes in as a value, so it can never become a command.
    for (index, value) in values.enumerated() { list.insert(NSAppleEventDescriptor(string: value), at: index + 1) }
    let event = NSAppleEventDescriptor(
      eventClass: AEEventClass(kASAppleScriptSuite), eventID: AEEventID(kASSubroutineEvent),
      targetDescriptor: .null(), returnID: AEReturnID(kAutoGenerateReturnID),
      transactionID: AETransactionID(kAnyTransactionID))
    // It keeps the names of its commands in small letters.
    event.setDescriptor(NSAppleEventDescriptor(string: command.lowercased()), forKeyword: AEKeyword(keyASSubroutineName))
    event.setParam(list, forKeyword: AEKeyword(keyDirectObject))
    var error: NSDictionary?
    let result = NSAppleScript(source: commands)?.executeAppleEvent(event, error: &error)
    if let number = error?[NSAppleScript.errorNumber] as? Int {
      if [Int(errAEEventNotPermitted), Int(errAEEventWouldRequireUserConsent)].contains(number) { throw NotAllowed() }
      throw Problem("Messages couldn't do that (\(number)).")
    }
    guard let result else { throw Problem("Messages couldn't do that.") }
    return result
  }

  func open() async throws {
    guard let place = NSWorkspace.shared.urlForApplication(withBundleIdentifier: messages) else {
      throw Problem("This Mac has no Messages.")
    }
    let quietly = NSWorkspace.OpenConfiguration()
    quietly.activates = false
    quietly.hides = true
    quietly.addsToRecentItems = false
    _ = try await NSWorkspace.shared.openApplication(at: place, configuration: quietly)
  }

  /// The Mac only knows this while Messages is open. Otherwise it shows at the first message.
  func controlsMessages(isAsking: Bool) -> String {
    let target = NSAppleEventDescriptor(bundleIdentifier: messages)
    let status = AEDeterminePermissionToAutomateTarget(target.aeDesc, typeWildCard, typeWildCard, isAsking)
    switch Int(status) {
    case Int(noErr), Int(procNotFound): return "full"
    case Int(errAEEventWouldRequireUserConsent): return "not-asked"
    default: return "refused"
    }
  }
#endif

func access(isAsking: Bool) async throws -> String {
  if isAsking { _ = try? await store.requestAccess(for: .contacts) }
  guard knowsPeople() == "full" else { return knowsPeople() }
  #if os(macOS)
    if isAsking { try await open() }
    return controlsMessages(isAsking: isAsking)
  #else
    return "full"
  #endif
}

func answer(_ request: Request) async throws -> Answer {
  if ["ask", "access"].contains(request.do) { return Answer(access: try await access(isAsking: request.do == "ask")) }
  if knowsPeople() != "full" { return Answer(access: knowsPeople()) }
  if request.do == "people" { return Answer(people: try people(), region: Locale.current.region?.identifier) }
  #if os(macOS)
    do {
      if request.do == "chats" {
        return Answer(chats: try (request.handles ?? []).filter { try run("hasChat", $0).booleanValue })
      }
      if request.do == "send", let to = request.to, let text = request.text {
        return Answer(sent: try run("deliver", to, text).stringValue)
      }
    } catch is NotAllowed {
      return Answer(access: "refused")
    }
  #endif
  throw Problem("He can't do that with Messages.")
}

try await serve({ Answer(problem: $0) }) { (request: Request) in try await answer(request) }
