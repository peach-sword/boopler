import AccessorySetupKit
import CoreBluetooth
import UIKit

// Finds a new Boopler with Apple's own sheet, and talks to him over Bluetooth. Because of the sheet, nobody has to allow the app to use Bluetooth: it only
// ever sees the one that somebody has tapped on.
//
// His side is Espressif's protocomm. He has one service, and one characteristic for each endpoint. Every question is a write, and the answer is what one
// reads from the same characteristic afterwards.

/// Why it didn't work. The page has the words for each one, see `PressProblem` in software/boopler/phone/state.ts.
enum AirTrouble: String, Error {
  case closed, nobody, lost, headphones, failed
  case noBluetooth = "no-bluetooth"
}

/// Addresses that he shows, the same as in software/boopler/phone/air.ts.
struct AirAddresses {
  let service: CBUUID
  /// By the name of the endpoint.
  let endpoints: [String: CBUUID]
}

@MainActor
final class Air: NSObject {
  /// Somebody hears it once he's gone, also if the app has closed the connection itself.
  var onGone: (Int) -> Void = { _ in }

  private let addresses: AirAddresses
  private let picture: UIImage
  /// Undefined until the first search, and again once iOS has ended it.
  private var session: ASAccessorySession?

  private var picked: ASAccessory?
  private var finding: CheckedContinuation<Int, Error>?
  /// Grows whenever one ends, so what comes late from the last sheet doesn't end the next one.
  private var search = 0
  /// Grows with each connection, so an answer that comes late never belongs to the next one.
  private var number = 0
  /// Only while there's one to talk to. Without any, iOS says that the app may not use Bluetooth.
  private var central: CBCentralManager?
  private var wanted: UUID?
  private var peripheral: CBPeripheral?
  private var characteristics: [CBUUID: CBCharacteristic] = [:]
  private var asking: CheckedContinuation<Data, Error>?
  /// He may be somewhere at the edge of the radio, and iOS would try for ever.
  private var tooLong: Task<Void, Never>?

  init(addresses: AirAddresses, picture: UIImage) {
    self.addresses = addresses
    self.picture = picture
  }

  /// Shows the sheet, and gives the number of the connection once somebody has tapped on him.
  func find() async throws -> Int {
    stop()
    let mine = search
    let session = try await openSession()
    // One from the last time. The sheet only shows those that the app doesn't know yet, and he may be new again.
    for known in session.accessories { await forget(known, in: session) }
    guard mine == search else { throw AirTrouble.closed }
    return try await withCheckedThrowingContinuation { continuation in
      finding = continuation
      session.showPicker(for: [item()]) { [weak self] error in
        guard let error else { return }
        let trouble = Air.trouble(of: error)
        Task { @MainActor in self?.end(trouble, ofSearch: mine) }
      }
    }
  }

  /// Ends the search or the connection. The sheet itself can only be closed by somebody.
  func stop() {
    search += 1
    end(.closed)
  }

  func ask(_ connection: Int, _ endpoint: String, _ message: Data) async throws -> Data {
    guard connection == number, asking == nil, let peripheral, let uuid = addresses.endpoints[endpoint],
      let characteristic = characteristics[uuid]
    else { throw AirTrouble.lost }
    return try await withCheckedThrowingContinuation { continuation in
      asking = continuation
      peripheral.writeValue(message, for: characteristic, type: .withResponse)
    }
  }

  func close(_ connection: Int) {
    if connection == number { end(.lost) }
  }

  // MARK: - The sheet

  private func openSession() async throws -> ASAccessorySession {
    if let session { return session }
    let opened = ASAccessorySession()
    if #available(iOS 26.0, *) {
      // By default it gives up after 30 seconds, and some people still have to find him.
      let settings = ASPickerDisplaySettings.default
      settings.discoveryTimeout = .medium
      opened.pickerDisplaySettings = settings
    }
    let isActive = await withCheckedContinuation { (continuation: CheckedContinuation<Bool, Never>) in
      var isWaiting = true
      opened.activate(on: .main) { [weak self] event in
        MainActor.assumeIsolated {
          if isWaiting, event.eventType == .activated || event.eventType == .invalidated {
            isWaiting = false
            return continuation.resume(returning: event.eventType == .activated)
          }
          self?.hear(event)
        }
      }
    }
    guard isActive else { throw AirTrouble.failed }
    session = opened
    return opened
  }

  private func item() -> ASPickerDisplayItem {
    let descriptor = ASDiscoveryDescriptor()
    // Not only those right next to the phone (`bluetoothRange`). Nobody knows how strong his radio looks to an iPhone, and one that doesn't show up
    // is worse than two of them: the pictures tell them apart anyway.
    descriptor.bluetoothServiceUUID = addresses.service
    let item = ASPickerDisplayItem(name: "Boopler", productImage: picture, descriptor: descriptor)
    // After the tap, he still needs the Wi-Fi and a room. So the sheet doesn't say that he's ready.
    item.setupOptions = [.finishInApp]
    return item
  }

  private func hear(_ event: ASAccessoryEvent) {
    switch event.eventType {
    case .accessoryAdded:
      picked = event.accessory
    case .pickerDidDismiss:
      if let accessory = picked {
        picked = nil
        return connect(to: accessory)
      }
      // Whoever closes the sheet has picked nobody. If it has closed for another reason, that one comes at about the same time.
      let mine = search
      Task { [weak self] in
        try? await Task.sleep(for: .milliseconds(300))
        self?.end(.closed, ofSearch: mine)
      }
    case .invalidated:
      session = nil
      end(.failed)
    default:
      break
    }
  }

  private nonisolated static func trouble(of error: Error) -> AirTrouble {
    switch (error as? ASError)?.code {
    case .userCancelled: .closed
    case .discoveryTimeout: .nobody
    case .userRestricted, .pickerRestricted: .noBluetooth
    default: .failed
    }
  }

  private func forget(_ accessory: ASAccessory, in session: ASAccessorySession) async {
    await withCheckedContinuation { continuation in
      session.removeAccessory(accessory) { _ in continuation.resume() }
    }
  }

  // MARK: - The connection

  private func connect(to accessory: ASAccessory) {
    guard finding != nil else { return }
    tooLong = Task { [weak self] in
      try? await Task.sleep(for: .seconds(15))
      guard !Task.isCancelled, let self else { return }
      self.end(self.central?.state == .poweredOn ? .lost : .noBluetooth)
    }
    wanted = accessory.bluetoothIdentifier
    // It says by itself when it's ready. Only then somebody can ask it for him.
    central = CBCentralManager(delegate: self, queue: .main)
  }

  private func reach(_ central: CBCentralManager) {
    guard let wanted, let him = central.retrievePeripherals(withIdentifiers: [wanted]).first else {
      return end(.lost)
    }
    peripheral = him
    him.delegate = self
    central.connect(him)
  }

  private func ready() {
    tooLong?.cancel()
    number += 1
    finding?.resume(returning: number)
    finding = nil
  }

  private func end(_ why: AirTrouble, ofSearch its: Int) {
    if its == search, finding != nil, wanted == nil { end(why) }
  }

  private func end(_ why: AirTrouble) {
    let wasConnected = finding == nil
    tooLong?.cancel()
    wanted = nil
    finding?.resume(throwing: why)
    finding = nil
    asking?.resume(throwing: AirTrouble.lost)
    asking = nil
    characteristics = [:]
    let radio = central
    radio?.delegate = nil
    central = nil
    guard let him = peripheral else { return }
    him.delegate = nil
    peripheral = nil
    radio?.cancelPeripheralConnection(him)
    if wasConnected { onGone(number) }
  }
}

extension Air: @preconcurrency CBCentralManagerDelegate {
  func centralManagerDidUpdateState(_ central: CBCentralManager) {
    switch central.state {
    case .poweredOn: if peripheral == nil { reach(central) }
    // Right after somebody has picked him, iOS first says that it's off, and that it's on a moment later. So "off" only counts once the app has him.
    case .poweredOff: if peripheral != nil { end(.noBluetooth) }
    // It may still have to hear that somebody has picked one. If that takes too long, `connect` ends it.
    default: break
    }
  }

  func centralManager(_ central: CBCentralManager, didConnect peripheral: CBPeripheral) {
    peripheral.discoverServices([addresses.service])
  }

  func centralManager(_ central: CBCentralManager, didFailToConnect peripheral: CBPeripheral, error: Error?) {
    if peripheral == self.peripheral { end(.lost) }
  }

  func centralManager(_ central: CBCentralManager, didDisconnectPeripheral peripheral: CBPeripheral, error: Error?) {
    if peripheral == self.peripheral { end(.lost) }
  }
}

extension Air: @preconcurrency CBPeripheralDelegate {
  func peripheral(_ peripheral: CBPeripheral, didDiscoverServices error: Error?) {
    guard error == nil, let service = peripheral.services?.first(where: { $0.uuid == addresses.service }) else {
      return end(.lost)
    }
    peripheral.discoverCharacteristics(Array(addresses.endpoints.values), for: service)
  }

  func peripheral(_ peripheral: CBPeripheral, didDiscoverCharacteristicsFor service: CBService, error: Error?) {
    for one in service.characteristics ?? [] { characteristics[one.uuid] = one }
    let isComplete = addresses.endpoints.values.allSatisfy { characteristics[$0] != nil }
    if isComplete { ready() } else { end(.lost) }
  }

  func peripheral(_ peripheral: CBPeripheral, didWriteValueFor characteristic: CBCharacteristic, error: Error?) {
    // He refuses with an error, and then he doesn't talk to this connection any more.
    if error == nil { peripheral.readValue(for: characteristic) } else { end(.lost) }
  }

  func peripheral(_ peripheral: CBPeripheral, didUpdateValueFor characteristic: CBCharacteristic, error: Error?) {
    guard error == nil, let answer = characteristic.value else { return end(.lost) }
    asking?.resume(returning: answer)
    asking = nil
  }
}
