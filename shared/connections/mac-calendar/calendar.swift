import EventKit

// The Boopler's way to the calendars of this Mac.

struct Request: Decodable {
  let `do`: String
  /// Nothing outside of these calendars, for trying it out.
  let only: [String]?
  let from, to, words: String?
  let most: Int?
  /// Which one is meant. One that repeats has the same `id` each time, so `at` says when it begins.
  let id: String?
  let at: Double?
  let andLater: Bool?
  /// Somebody has said yes to this change.
  let isAllowed: Bool?
  let title, start, end, place, notes, calendar: String?
  let repeats, until: String?
  let every: Int?
  let on: [String]?
  let alarmMinutes: Int?
}

struct Appointment: Encodable {
  let id: String
  let at: Double
  let title, start, end, calendar: String
  let place, notes, youAnswered: String?
  let guests: [String]?
  let repeats: Bool?
}

struct Listed: Encodable {
  let name, account: String
  let canChange, isUsual: Bool
}

struct Answer: Encodable {
  var access: String?
  var appointments: [Appointment]?
  var hasMore: Bool?
  var appointment: Appointment?
  var calendars: [Listed]?
  var problem: String?
  /// Nothing has changed yet, because somebody has to say yes first. This is why.
  var wantsYes: String?
}

// Times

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
let seconds = format("yyyy-MM-dd'T'HH:mm:ss")

/// A time, or a whole day if it's only a date.
struct Moment {
  let date: Date
  let isDay: Bool
  init(_ text: String) throws {
    isDay = text.count == 10
    let date = [days, minutes, seconds].lazy.compactMap { $0.date(from: text) }.first
    guard let date = date ?? ISO8601DateFormatter().date(from: text) else {
      throw Problem("\(text) is no date such as 2026-12-29, and no time such as 2026-12-29T14:00.")
    }
    self.date = date
  }
  /// Where it's over. A whole day ends at midnight.
  var over: Date { isDay ? date.addingDays(1) : date }
}

extension Date {
  func addingDays(_ count: Int) -> Date {
    Calendar.current.date(byAdding: .day, value: count, to: self)!
  }
}

extension String {
  /// "Zürich" and "zurich" are the same for somebody who speaks.
  var plain: String { folding(options: [.caseInsensitive, .diacriticInsensitive], locale: nil) }
}

// The calendars

let store = EKEventStore()

func access() -> String {
  switch EKEventStore.authorizationStatus(for: .event) {
  case .fullAccess: "full"
  case .notDetermined: "not-asked"
  default: "refused"
  }
}

struct Desk {
  let request: Request

  var calendars: [EKCalendar] {
    let all = store.calendars(for: .event)
    guard let only = request.only else { return all }
    return all.filter { only.contains($0.title) }
  }

  func calendar(named name: String?) throws -> EKCalendar {
    let mine = calendars.filter(\.allowsContentModifications)
    if let name {
      let found = mine.first { $0.title.plain == name.plain } ?? mine.first { $0.title.plain.contains(name.plain) }
      if let found { return found }
      let names = mine.map(\.title).joined(separator: ", ")
      throw Problem("He can't change a calendar called \(name). He can change: \(names).")
    }
    let usual = store.defaultCalendarForNewEvents
    guard let calendar = mine.first(where: { $0.calendarIdentifier == usual?.calendarIdentifier }) ?? mine.first else {
      throw Problem("There's no calendar that he can change.")
    }
    return calendar
  }

  func events(from: Date, to: Date) -> [EKEvent] {
    // No calendars at all would mean every calendar.
    guard !calendars.isEmpty else { return [] }
    return store.events(matching: store.predicateForEvents(withStart: from, end: to, calendars: calendars))
  }

  func find() throws -> Answer {
    let words = (request.words ?? "").plain.split(separator: " ")
    let from = try request.from.map { try Moment($0).date } ?? Calendar.current.startOfDay(for: Date())
    let to = try request.to.map { try Moment($0).over } ?? from.addingDays(words.isEmpty ? 7 : 366)
    guard from <= to else { throw Problem("The end is before the beginning.") }
    let found = events(from: from, to: to).filter { event in
      let text = [event.title, event.location, event.notes, event.calendar.title]
        .compactMap { $0 } + (event.attendees ?? []).compactMap(\.name)
      let whole = text.joined(separator: " ").plain
      return words.allSatisfy { whole.contains($0) }
    }.sorted { $0.startDate < $1.startDate }
    let most = request.most ?? 40
    return Answer(appointments: found.prefix(most).map(shown), hasMore: found.count > most)
  }

  /// The one that somebody means, as it is right now.
  func meant() throws -> EKEvent {
    guard let id = request.id, let at = request.at else { throw Problem("Which appointment is meant is missing.") }
    let start = Date(timeIntervalSince1970: at)
    guard let event = events(from: start.addingTimeInterval(-60), to: start.addingTimeInterval(60))
      .first(where: { $0.eventIdentifier == id && $0.startDate == start })
    else { throw Problem("This appointment isn't there any more. Look it up again.") }
    guard event.calendar.allowsContentModifications else {
      throw Problem("Nobody can change anything in the calendar \(event.calendar.title).")
    }
    return event
  }

  func fill(_ event: EKEvent) throws {
    if let title = request.title { event.title = title }
    if let place = request.place { event.location = place }
    if let notes = request.notes { event.notes = notes }
    if let calendar = request.calendar { event.calendar = try self.calendar(named: calendar) }
    try setTimes(event)
    if let repeats = request.repeats { try setRepeats(event, repeats) }
    if let alarm = request.alarmMinutes { event.alarms = [EKAlarm(relativeOffset: Double(-60 * alarm))] }
  }

  func setTimes(_ event: EKEvent) throws {
    let hour = 3_600.0
    let end = try request.end.map(Moment.init)
    if let start = try request.start.map(Moment.init) {
      // Moved to another time, it stays as long as it was.
      let before = event.startDate == nil || event.isAllDay != start.isDay
        ? (start.isDay ? 0 : hour) : event.endDate.timeIntervalSince(event.startDate)
      event.isAllDay = start.isDay
      event.timeZone = start.isDay ? nil : .current
      event.startDate = start.date
      event.endDate = end?.date ?? start.date.addingTimeInterval(before)
    } else if let end {
      event.endDate = end.date
    }
    guard event.startDate <= event.endDate else { throw Problem("The end is before the beginning.") }
  }

  func setRepeats(_ event: EKEvent, _ repeats: String) throws {
    for rule in event.recurrenceRules ?? [] { event.removeRecurrenceRule(rule) }
    if repeats == "never" { return }
    let frequencies: [String: EKRecurrenceFrequency] = [
      "daily": .daily, "weekly": .weekly, "monthly": .monthly, "yearly": .yearly,
    ]
    let weekdays: [String: EKWeekday] = [
      "monday": .monday, "tuesday": .tuesday, "wednesday": .wednesday, "thursday": .thursday,
      "friday": .friday, "saturday": .saturday, "sunday": .sunday,
    ]
    guard let frequency = frequencies[repeats] else { throw Problem("It can't repeat \(repeats).") }
    let on = try request.on?.map { name in
      guard let weekday = weekdays[name.lowercased()] else { throw Problem("\(name) is no day of the week.") }
      return EKRecurrenceDayOfWeek(weekday)
    }
    let until = try request.until.map { EKRecurrenceEnd(end: try Moment($0).over.addingTimeInterval(-1)) }
    event.addRecurrenceRule(EKRecurrenceRule(
      recurrenceWith: frequency, interval: max(1, request.every ?? 1),
      daysOfTheWeek: on, daysOfTheMonth: nil, monthsOfTheYear: nil,
      weeksOfTheYear: nil, daysOfTheYear: nil, setPositions: nil, end: until))
  }

  /// A row that names exactly one day, such as "every Monday" or "on the 4th", stays on it, also after somebody has moved it
  /// to another date with all later ones. Only the first one would move then. That's a quirk of Apple: with several days, the
  /// right one moves along. Without a day in its rule, a row follows its start, and Apple still counts right how often it
  /// repeats. The new start has to be in there already, because at the end of a month, Apple takes the day from the old one.
  func freeDay(of event: EKEvent, movedFrom before: Date) {
    guard request.andLater == true, request.repeats == nil, let start = event.startDate,
      !Calendar.current.isDate(start, inSameDayAs: before), let rule = event.recurrenceRules?.first else { return }
    let (weekdays, monthdays) = (rule.daysOfTheWeek ?? [], rule.daysOfTheMonth ?? [])
    guard rule.frequency == .weekly ? weekdays.count == 1 : monthdays.count == 1 && weekdays.isEmpty else { return }
    event.removeRecurrenceRule(rule)
    event.addRecurrenceRule(EKRecurrenceRule(
      recurrenceWith: rule.frequency, interval: rule.interval, end: rule.recurrenceEnd))
  }

  var span: EKSpan { request.andLater == true ? .futureEvents : .thisEvent }

  func add() throws -> Answer {
    guard request.title != nil, request.start != nil else { throw Problem("A title and a start are needed.") }
    let event = EKEvent(eventStore: store)
    event.calendar = try calendar(named: request.calendar)
    try fill(event)
    try store.save(event, span: .futureEvents, commit: true)
    return Answer(appointment: shown(event))
  }

  func change() throws -> Answer {
    let event = try meant()
    // Somebody may have invited people since he looked it up, and they notice when it changes.
    if request.isAllowed != true, let guests = shown(event).guests {
      return Answer(wantsYes: "These people are in it, too: \(guests.joined(separator: ", ")).")
    }
    let before: Date = event.startDate
    try fill(event)
    freeDay(of: event, movedFrom: before)
    try store.save(event, span: span, commit: true)
    return Answer(appointment: shown(event))
  }

  func delete() throws -> Answer {
    let event = try meant()
    // Said before it's gone, so the AI can put it back if somebody changes their mind.
    let was = shown(event)
    try store.remove(event, span: span, commit: true)
    return Answer(appointment: was)
  }

  func list() -> Answer {
    let usual = store.defaultCalendarForNewEvents?.calendarIdentifier
    return Answer(calendars: calendars.map {
      Listed(
        name: $0.title, account: $0.source?.title ?? "", canChange: $0.allowsContentModifications,
        isUsual: $0.calendarIdentifier == usual)
    })
  }

  func answer() async throws -> Answer {
    if request.do == "ask" { _ = try? await store.requestFullAccessToEvents() }
    if ["ask", "access"].contains(request.do) || access() != "full" { return Answer(access: access()) }
    switch request.do {
    case "find": return try find()
    case "add": return try add()
    case "change": return try change()
    case "delete": return try delete()
    case "calendars": return list()
    default: throw Problem("He can't do that in a calendar.")
    }
  }
}

func shown(_ event: EKEvent) -> Appointment {
  func text(_ value: String?, _ most: Int = 200) -> String? {
    guard let value = value?.trimmingCharacters(in: .whitespacesAndNewlines), !value.isEmpty else { return nil }
    return String(value.prefix(most))
  }
  let format = event.isAllDay ? days : minutes
  let guests = (event.attendees ?? []).filter { !$0.isCurrentUser }
    .map { $0.name ?? $0.url.absoluteString.replacingOccurrences(of: "mailto:", with: "") }
  let me = event.attendees?.first(where: \.isCurrentUser)?.participantStatus
  let answers: [EKParticipantStatus: String] = [.declined: "no", .tentative: "maybe", .pending: "nothing yet"]
  return Appointment(
    id: event.eventIdentifier, at: event.startDate.timeIntervalSince1970,
    title: text(event.title) ?? "", start: format.string(from: event.startDate),
    end: format.string(from: event.endDate), calendar: event.calendar.title,
    place: text(event.location), notes: text(event.notes, 500), youAnswered: me.flatMap { answers[$0] },
    guests: guests.isEmpty ? nil : guests, repeats: event.hasRecurrenceRules ? true : nil)
}

try await serve({ Answer(problem: $0) }) { (request: Request) in
  try await Desk(request: request).answer()
}
