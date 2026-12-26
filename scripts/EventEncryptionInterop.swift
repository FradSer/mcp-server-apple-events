// Only the synthetic fixture and a public sequence of test bytes are used.
import CryptoKit
import Foundation

private let testKey = SymmetricKey(data: Data((0..<32).map { UInt8($0) }))

#if CRYPTOKIT_ONLY

  // Fast offline check with the system CryptoKit. The SwiftPM test below
  // additionally exercises the real model codecs and AppleSyncKit.
  @main
  private struct CryptoKitCheck {
    typealias Object = [String: Any]
    enum FixtureError: Error { case invalid }

    static func main() throws {
      let directory = URL(fileURLWithPath: CommandLine.arguments[1])
      let data = try Data(contentsOf: directory.appendingPathComponent("node.json"))
      guard let input = try JSONSerialization.jsonObject(with: data) as? [String: [String: Object]],
        let plain = input["plain"], let wire = input["wire"]
      else { throw FixtureError.invalid }
      var restored: [String: Object] = [:]
      var sealed: [String: Object] = [:]
      for kind in ["reminder", "event"] {
        guard let original = plain[kind], let incoming = wire[kind],
          let id = original["id"] as? String, let notes = incoming["notes"] as? String,
          let box = try JSONSerialization.jsonObject(with: Data(notes.utf8)) as? Object,
          box["v"] as? Int == 1,
          let p = box["p"] as? String, let combined = Data(base64Encoded: p),
          let i = box["i"] as? String, let iv = Data(base64Encoded: i),
          iv.count == 12, combined.prefix(12) == iv
        else { throw FixtureError.invalid }
        let modified = original["lastModifiedDate"] ?? original["creationDate"] ?? ""
        let aad = Data("\(id)|\(modified)".utf8)
        let opened = try AES.GCM.open(
          AES.GCM.SealedBox(combined: combined), using: testKey, authenticating: aad)
        guard var payload = try JSONSerialization.jsonObject(with: opened) as? Object
        else { throw FixtureError.invalid }
        var metadata = original
        var expected: Object = [:]
        let extra = kind == "reminder" ? "locationTrigger" : "attendees"
        for field in ["notes", "url", "location", "alarms", "recurrenceRules", extra] {
          expected[field] = metadata.removeValue(forKey: field)
          if field != "notes", let value = incoming[field], !(value is NSNull) {
            throw FixtureError.invalid
          }
        }
        if let attendees = expected["attendees"] as? [[String: String]] {
          expected["attendees"] = attendees.compactMap { $0["url"] }
        }
        guard NSDictionary(dictionary: expected).isEqual(to: payload) else {
          throw FixtureError.invalid
        }
        if let urls = payload["attendees"] as? [String] {
          payload["attendees"] = urls.map { ["url": $0] }
        }
        restored[kind] = metadata.merging(payload) { _, privateValue in privateValue }

        let bytes = try JSONSerialization.data(withJSONObject: expected)
        let result = try AES.GCM.seal(bytes, using: testKey, authenticating: aad)
        guard let body = result.combined else { throw FixtureError.invalid }
        let carrier: Object = [
          "v": 1, "p": body.base64EncodedString(), "i": Data(result.nonce).base64EncodedString(),
        ]
        metadata["notes"] = String(
          decoding: try JSONSerialization.data(withJSONObject: carrier), as: UTF8.self)
        sealed[kind] = metadata
      }
      let output = try JSONSerialization.data(withJSONObject: ["plain": restored, "wire": sealed])
      try output.write(to: directory.appendingPathComponent("swift.json"))
    }
  }

#else

  import AppleSyncKit
  import EventModels
  import EventSync
  import XCTest

  final class EventEncryptionInteropTests: XCTestCase {
    private struct Records: Codable {
      let reminder: Reminder
      let event: CalendarEvent
    }
    private struct Exchange: Codable {
      let plain: Records
      let wire: Records
    }

    func testRoundTripWithNode() async throws {
      let root = URL(fileURLWithPath: #filePath)
        .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
      let input = try JSONDecoder().decode(
        Exchange.self, from: Data(contentsOf: root.appendingPathComponent("node.json")))
      let service = EventEncryptor(encryption: EncryptionService(key: testKey))
      let r = try await service.decryptReminders([input.wire.reminder])
      let e = try await service.decryptEvents([input.wire.event])
      let sealedR = try await service.encryptReminders([input.plain.reminder])
      let sealedE = try await service.encryptEvents([input.plain.event])
      let output = Exchange(
        plain: Records(reminder: try XCTUnwrap(r.first), event: try XCTUnwrap(e.first)),
        wire: Records(reminder: try XCTUnwrap(sealedR.first), event: try XCTUnwrap(sealedE.first)))
      try JSONEncoder().encode(output).write(to: root.appendingPathComponent("swift.json"))
    }
  }

#endif
