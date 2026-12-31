import AVFoundation
import CoreBluetooth
import ExpoModulesCore
import UIKit

// The door between the app and Air.swift. The app's side is in src/air.ts.

final class AirException: GenericException<String>, @unchecked Sendable {
  override var code: String { param }
  override var reason: String { "The Boopler can't be reached: \(param)" }
}

struct Addresses: Record {
  @Field var service: String = ""
  @Field var endpoints: [String: String] = [:]
}

public final class BooplerAirModule: Module {
  @MainActor private var air: Air?
  private var player: AVAudioPlayer?

  public func definition() -> ModuleDefinition {
    Name("BooplerAir")

    Events("gone")

    AsyncFunction("find") { (addresses: Addresses) async throws -> Int in
      try await self.tell { try await self.open(addresses).find() }
    }

    AsyncFunction("stop") { () async in
      await MainActor.run { self.air?.stop() }
    }

    AsyncFunction("ask") { (connection: Int, endpoint: String, message: Data) async throws -> Data in
      try await self.tell {
        guard let air = await self.air else { throw AirTrouble.lost }
        return try await air.ask(connection, endpoint, message)
      }
    }

    AsyncFunction("close") { (connection: Int) async in
      await MainActor.run { self.air?.close(connection) }
    }

    // A WAV file. It also comes with the mute switch on, because he can't hear a phone that's silent.
    AsyncFunction("play") { (sound: Data) async throws in
      let audio = AVAudioSession.sharedInstance()
      try audio.setCategory(.playback, options: [.duckOthers])
      try audio.setActive(true)
      guard audio.currentRoute.outputs.allSatisfy({ $0.portType == .builtInSpeaker }) else {
        // Somebody wears headphones, or the sound goes to a television, so he'd hear nothing of it. An app can only change that with a category that also
        // records, and nobody should ever wonder whether this one wants the microphone.
        try? audio.setActive(false, options: .notifyOthersOnDeactivation)
        throw AirException(AirTrouble.headphones.rawValue)
      }
      let player = try AVAudioPlayer(data: sound)
      self.player = player
      player.play()
      // The last of it is still on its way to the loudspeaker.
      try await Task.sleep(for: .seconds(player.duration + 0.15))
      try? audio.setActive(false, options: .notifyOthersOnDeactivation)
    }
  }

  @MainActor private func open(_ addresses: Addresses) -> Air {
    if let air { return air }
    // As large as the sheet shows it, 180 by 120 points.
    let picture = Bundle(for: BooplerAirModule.self).url(forResource: "boopler", withExtension: "webp")
      .flatMap { try? Data(contentsOf: $0) }
      .flatMap { UIImage(data: $0, scale: 3) }
    let made = Air(
      addresses: AirAddresses(
        service: CBUUID(string: addresses.service),
        endpoints: addresses.endpoints.mapValues { CBUUID(string: $0) }
      ),
      picture: picture ?? UIImage()
    )
    made.onGone = { [weak self] connection in self?.sendEvent("gone", ["connection": connection]) }
    air = made
    return made
  }

  /// The page has its own words for each of them.
  private func tell<Answer>(_ work: () async throws -> Answer) async throws -> Answer {
    do {
      return try await work()
    } catch let trouble as AirTrouble {
      throw AirException(trouble.rawValue)
    }
  }
}
