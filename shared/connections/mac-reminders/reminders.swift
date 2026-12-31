import EventKit

// The Boopler's way to the lists in Apple's Reminders. They're on people's iPhones, too, such as the shopping list.

struct Request: Decodable {
  let `do`: String
  /// The list's own id, because two can have the same name.
  let list: String?
  /// The name of a list to make first.
  let newList: String?
  let titles: [String]?
  let notes, when, id: String?
  let most: Int?
}

struct Reminder: Encodable {
  let id, title, list: String
  let when, notes: String?
}

struct Listed: Encodable {
  let id, name, account: String
}

struct Answer: Encodable {
  var access: String?
  var lists: [Listed]?
  var reminders: [Reminder]?
  var hasMore: Bool?
  /// Nobody has named a list, and there's no usual one.
  var needsList: Bool?
  var problem: String?
}

func format(_ pattern: String) -> DateFormatter {
  let format = DateFormatter()
  format.locale = Locale(identifier: "en_US_POSIX")
  format.calendar = Calendar(identifier: .gregorian)
  format.timeZone = .current
  format.dateFormat = pattern
  format.isLenient = false
  return format
}
let days = format("yyyy-MM-dd")
let minutes = format("yyyy-MM-dd'T'HH:mm")

let store = EKEventStore()

func access() -> String {
  switch EKEventStore.authorizationStatus(for: .reminder) {
  case .notDetermined: return "not-asked"
  case .fullAccess: return "full"
  default: return "refused"
  }
}

func lists() -> [EKCalendar] { store.calendars(for: .reminder) }

func listed() -> [Listed] {
  lists().map { Listed(id: $0.calendarIdentifier, name: $0.title, account: $0.source?.title ?? "") }
}

func list(_ id: String) throws -> EKCalendar {
  guard let found = lists().first(where: { $0.calendarIdentifier == id }) else {
    throw Problem("This list isn't there any more.")
  }
  return found
}

/// Beside the usual one, so it's on the iPhone, too.
func makeList(_ name: String) throws -> EKCalendar {
  let beside = store.defaultCalendarForNewReminders() ?? lists().first
  let accounts = store.sources.filter { [.calDAV, .local].contains($0.sourceType) }
  guard let account = beside?.source ?? accounts.first else { throw Problem("This Mac has no account for Reminders yet.") }
  let made = EKCalendar(for: .reminder, eventStore: store)
  made.title = name
  made.source = account
  try store.saveCalendar(made, commit: true)
  return made
}

func shown(_ reminder: EKReminder) -> Reminder {
  let due = reminder.dueDateComponents
  let when = due.flatMap { Calendar(identifier: .gregorian).date(from: $0) }
    .map { (due?.hour == nil ? days : minutes).string(from: $0) }
  let notes = reminder.notes.flatMap { $0.isEmpty ? nil : String($0.prefix(300)) }
  return Reminder(
    id: reminder.calendarItemIdentifier, title: reminder.title ?? "", list: reminder.calendar?.title ?? "", when: when,
    notes: notes)
}

func find(_ request: Request) async throws -> Answer {
  let only = try request.list.map { [try list($0)] }
  let predicate = store.predicateForIncompleteReminders(withDueDateStarting: nil, ending: nil, calendars: only)
  let found: [Reminder] = await withCheckedContinuation { done in
    store.fetchReminders(matching: predicate) { done.resume(returning: ($0 ?? []).map(shown)) }
  }
  let most = request.most ?? 50
  // With all of them, the lists come along. Otherwise, nobody would hear of an empty one.
  return Answer(
    lists: only == nil ? listed() : nil, reminders: Array(found.prefix(most)), hasMore: found.count > most)
}

func add(_ request: Request) throws -> Answer {
  // First the date. Otherwise a wrong one would leave an empty new list behind.
  let isDay = request.when?.count == 10
  let date = try request.when.map { when in
    guard let date = (isDay ? days : minutes).date(from: when) else {
      throw Problem("\(when) is no date such as 2026-12-29, and no time such as 2026-12-29T14:00.")
    }
    return date
  }
  // If somebody only has lists that they share, Apple names no usual one. The others would see it, so nobody may guess.
  guard let place = try request.newList.map(makeList) ?? request.list.map(list) ?? store.defaultCalendarForNewReminders()
  else { return Answer(needsList: true) }
  guard place.allowsContentModifications else { throw Problem("Nobody can change the list \(place.title).") }
  let added = try (request.titles ?? []).map { title in
    let reminder = EKReminder(eventStore: store)
    reminder.title = title
    reminder.notes = request.notes
    reminder.calendar = place
    if let date {
      let parts: Set<Calendar.Component> = isDay ? [.year, .month, .day] : [.year, .month, .day, .hour, .minute]
      reminder.dueDateComponents = Calendar(identifier: .gregorian).dateComponents(parts, from: date)
      #if os(iOS)
        reminder.startDateComponents = reminder.dueDateComponents
      #endif
      // Without it, a time only stands there and nothing rings.
      if !isDay { reminder.addAlarm(EKAlarm(absoluteDate: date)) }
    }
    try store.save(reminder, commit: false)
    return reminder
  }
  try store.commit()
  return Answer(reminders: added.map(shown))
}

func complete(_ request: Request) throws -> Answer {
  guard let id = request.id, let reminder = store.calendarItem(withIdentifier: id) as? EKReminder else {
    throw Problem("This one isn't there any more. Look at the list again.")
  }
  reminder.isCompleted = true
  try store.save(reminder, commit: true)
  return Answer(reminders: [shown(reminder)])
}

func answer(_ request: Request) async throws -> Answer {
  if request.do == "ask" { _ = try? await store.requestFullAccessToReminders() }
  if ["ask", "access"].contains(request.do) || access() != "full" { return Answer(access: access()) }
  switch request.do {
  case "lists": return Answer(lists: listed())
  case "find": return try await find(request)
  case "add": return try add(request)
  case "complete": return try complete(request)
  default: throw Problem("He can't do that with a list.")
  }
}

try await serve({ Answer(problem: $0) }) { (request: Request) in try await answer(request) }
