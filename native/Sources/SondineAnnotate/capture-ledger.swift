/// Where each of a call's captures stands (ADR 065): a stroke drawn before any capture
/// (`prepared`), the capture under way (`current`), and the ones ended, waiting for their film
/// (`closing`). Sondine's own; the session keeps one, generic so the tests use plain objects.
///
/// A capture begins with the prepared stroke when there is one (a phrase heard or the key
/// pressed in the middle of a stroke takes that stroke in), and a prepared stroke is used once:
/// the next stroke after the capture starts afresh.
public struct CaptureLedger<Item: AnyObject> {
    public private(set) var prepared: Item?
    public private(set) var current: Item?
    public private(set) var closing: [Item] = []

    public init() {}

    /// A stroke drawn with no capture under way: kept until it ends as ink, or is dropped.
    public mutating func prepare(_ item: Item) {
        prepared = item
    }

    public mutating func dropPrepared() {
        prepared = nil
    }

    /// The capture begins: with the prepared stroke, taken, or a new item.
    @discardableResult
    public mutating func begin(orMake make: () -> Item) -> Item {
        let item = prepared ?? make()
        prepared = nil
        current = item
        return item
    }

    /// The capture ends: it waits for its film.
    @discardableResult
    public mutating func end() -> Item? {
        guard let item = current else { return nil }
        current = nil
        closing.append(item)
        return item
    }

    /// The capture under way or waiting that `matches`.
    public func item(where matches: (Item) -> Bool) -> Item? {
        if let current, matches(current) { return current }
        return closing.first(where: matches)
    }

    /// Lets go of each waiting capture `done` says is settled.
    public mutating func settle(_ done: (Item) -> Bool) {
        closing.removeAll(where: done)
    }
}
