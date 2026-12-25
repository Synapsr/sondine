import Darwin
import Dispatch
import Foundation
import SondineKit

/// Dictation by Sondine (ADR 056): the microphone the helper already holds, written to a file
/// core reads as it grows, with the 0.5 s before the request and a tail after the release.
/// While Sondine listens the spool goes on unchanged and the dictation is also a `listen` span
/// of `app.sondine`; during a pause or a hold the microphone opens for the dictation alone and
/// nothing reaches the spool. A pause or a hold that begins while it records makes it private
/// for good and ends its span there. Queue-confined.
extension CaptureEngine {
    static let dictationBundleId = "app.sondine"

    // MARK: Requests

    func startDictation(requestId: String, dictationId: String, path: String) {
        let reject = { (code: ErrorCode, message: String) in self.emit(.error(code, message, replyTo: requestId)) }
        // One released, in its tail: it ends now and the new one starts (amended 2026-12-25). One
        // that still records is refused.
        var handedOver: Int?
        if let previous = dictation {
            guard previous.stopRequested != nil else { return reject(.requestRejected, "A dictation is already recording.") }
            handedOver = endTail(of: previous)
        }
        guard let config, captureAllowed else {
            return reject(.requestRejected, "The microphone cannot open now (not configured, asleep, or another user's session).")
        }
        guard !permissions.microphone.status.blocksCapture else { return reject(.permissionDenied, "Microphone access is denied.") }
        let target: (directory: String, name: String)
        do { target = try dictationTarget(path) } catch { return reject(.requestRejected, "\(error)") }

        // The source, decided before anything is created or opened.
        enum Plan {
            case live(TrackProcessor)
            case muted(TrackProcessor)
            case open(CatalogDevice)
        }
        let plan: Plan
        if let capture = mic {
            plan = capture.processor.discardInput ? .muted(capture.processor) : .live(capture.processor)
        } else {
            // Paused or held with the microphone stopped (Bluetooth, or a mute that failed), the
            // microphone off in Settings, or one that failed to start: open it for the dictation.
            let decision = MicrophonePolicy.decide(
                devices: devices.devices, defaultInput: devices.defaultInput, pin: pin, allowedTransports: config.microphone.allowedTransports,
                callFollow: callFollow.map { CallFollowCandidate(deviceUid: $0.uid) }
            )
            guard let choice = decision.choice else {
                emit(.dictationStopped(DictationStoppedEvent(dictationId: dictationId, samples: 0, speechHeard: false, reason: .noMicrophone, isPrivate: true, held: zones.heldMicrophone)))
                emit(.ack(requestId))
                return
            }
            plan = .open(choice.device)
        }

        let file: DictationFile
        do { file = try DictationFile(directory: target.directory, name: target.name) } catch { return reject(.requestRejected, "\(error)") }
        let removeFile = { _ = unlink(target.directory + "/" + target.name) }
        // A muted process hears nothing, whichever IOProc reads: unmute for the dictation.
        var unmuted = false
        if micMuted {
            do {
                try hal.setProcessInputMute(false)
                unmuted = true
            } catch {
                file.close()
                removeFile()
                return reject(.captureFailed, "Cannot unmute the microphone for the dictation: \(error).")
            }
        }
        let source: DictationRecording.Source
        let trackKey: String
        switch plan {
        case .live(let processor), .muted(let processor):
            source = .track(processor)
            trackKey = processor.trackKey
        case .open(let device):
            let recorder = VoiceReadRecorder(hal: hal) { [weak self] samples in
                samples.withUnsafeBufferPointer { self?.dictation?.append($0) }
            }
            do {
                try recorder.start(device: device)
            } catch {
                if unmuted, (try? hal.setProcessInputMute(true)) == nil { stopMicrophone(reason: paused.microphone ? .paused : .held) }
                file.close()
                removeFile()
                return reject(.captureFailed, "Cannot open the microphone for the dictation: \(error).")
            }
            source = .recorder(recorder, deviceUid: device.uid)
            trackKey = TrackKeys.input(device.uid)
        }

        let anchor = env.clock.anchor()
        var isPrivate = true
        var preRoll: [Int16] = []
        var listenStart: ClockPoint?
        if case .live(let processor) = plan {
            isPrivate = false
            preRoll = processor.preRoll?.contents ?? []
            listenStart = processor.preRollStart ?? ClockPoint(hostTicks: anchor.hostTicks, continuousNs: anchor.continuousNs)
            // After a dictation ended in its tail: only what its file does not hold.
            if let handedOver, handedOver < preRoll.count {
                preRoll = Array(preRoll.suffix(handedOver))
                listenStart = processor.clockPoint(sample: processor.nextSampleIndex - Int64(handedOver))
                    ?? ClockPoint(hostTicks: anchor.hostTicks, continuousNs: anchor.continuousNs)
            }
        }
        let recording = DictationRecording(
            id: dictationId, trackKey: trackKey, isPrivate: isPrivate, source: source, file: file,
            path: target.directory + "/" + target.name, startedNs: anchor.continuousNs
        )
        recording.unmutedInput = unmuted
        recording.held = zones.heldMicrophone
        recording.preRollSamples = preRoll.count
        recording.listenStart = listenStart
        recording.listenEnd = listenStart
        preRoll.withUnsafeBufferPointer { recording.append($0) }
        dictation = recording
        if case .track(let processor) = source {
            processor.dictationSink = { [weak self, weak processor] samples, liveEnd in
                guard let self, let recording = self.dictation else { return }
                recording.append(samples)
                if let liveEnd, !recording.isPrivate, recording.listenStart != nil, let processor {
                    recording.listenEnd = processor.clockPoint(sample: liveEnd)
                }
            }
        }
        do { try recording.flush() } catch { return finishDictation(.error) }
        emit(.dictationStarted(DictationStartedEvent(
            dictationId: dictationId, trackKey: trackKey, preRollSamples: preRoll.count, isPrivate: isPrivate, held: recording.held
        )))
        if let listenStart { emit(.listen(dictationListen(dictationId, .active, at: listenStart))) }
        emit(.ack(requestId))
        startDictationTimer(recording)
    }

    /// Ends a released dictation in its tail because the next one starts. Of the live track's
    /// pre-roll, the next takes the samples this file never got and the newest of its tail past
    /// the shortest tail: the count returned, none when the two did not hear the same samples.
    private func endTail(of previous: DictationRecording) -> Int {
        var handedOver = 0
        if case .track(let processor) = previous.source, !previous.isPrivate, let stop = previous.stopRequested,
           mic?.processor === processor, !processor.discardInput {
            let ring = Int64(processor.preRoll?.count ?? 0)
            let tail = previous.samples - stop.samples
            var give = max(0, min(tail - DictationRecording.minimumTail, ring - previous.skipped))
            if (try? previous.giveBack(give)) == nil { give = 0 }
            handedOver = Int(max(0, min(ring, previous.skipped + give)))
            if previous.listenStart != nil, let end = processor.clockPoint(sample: processor.nextSampleIndex - Int64(handedOver)) {
                previous.listenEnd = end
            }
        }
        finishDictation(previous.reachedLimit ? .limit : .stop)
        return handedOver
    }

    func stopDictation(requestId: String, dictationId: String) {
        guard let recording = dictation, recording.id == dictationId else {
            emit(.error(.requestRejected, "This dictation is not recording.", replyTo: requestId))
            return
        }
        recording.requestStop(nowNs: env.clock.anchor().continuousNs)
        emit(.ack(requestId))
    }

    func cancelDictation(requestId: String, dictationId: String) {
        guard let recording = dictation, recording.id == dictationId else {
            emit(.error(.requestRejected, "This dictation is not recording.", replyTo: requestId))
            return
        }
        finishDictation(.cancel)
        emit(.ack(requestId))
    }

    /// Core's connection went away: nobody will read or delete the file, so the dictation is
    /// cancelled and its file removed. The next core learns it from `dictation.stopped`.
    func abandonDictation() {
        guard let recording = dictation else { return }
        finishDictation(.cancel)
        _ = unlink(recording.path)
    }

    /// A pause or a hold begins on the microphone a dictation reads (before the run closes):
    /// the dictation is private from now on, and its `listen` span ends at the last sample the
    /// spool got, or at a hold's cut when that comes first.
    func dictationTurnsPrivate(cutNs: UInt64?) {
        // A hold, even during a pause already private: latched, so nothing of it is kept.
        if let recording = dictation, zones.heldMicrophone { recording.held = true }
        guard let recording = dictation, !recording.isPrivate else { return }
        let span = recording.listenStart.map { start in (start: start, end: recording.listenEnd ?? start) }
        recording.becomePrivate()
        guard let span else { return }
        var end = span.end
        if let cutNs, case .track(let processor) = recording.source, let cut = processor.clockPoint(sample: processor.sampleIndex(atNs: cutNs)),
           cut.continuousNs.value < end.continuousNs.value {
            end = cut.continuousNs.value < span.start.continuousNs.value ? span.start : cut
        }
        emit(.listen(dictationListen(recording.id, .ended, at: end)))
    }

    // MARK: Recording

    /// Its tick runs at `dictationQoS`, and its events go out at it; the timer goes with the
    /// dictation (`finishDictation`, whatever ends it), so nothing stays raised after it.
    private func startDictationTimer(_ recording: DictationRecording) {
        guard options.timers else { return }
        let timer = DispatchSource.makeTimerSource(queue: queue)
        let interval = DispatchTimeInterval.milliseconds(options.dictationTickMs)
        timer.schedule(deadline: .now() + interval, repeating: interval, leeway: .milliseconds(10))
        timer.setEventHandler(qos: Self.dictationQoS, flags: .enforceQoS) { [weak self] in self?.dictationTick() }
        timer.resume()
        recording.timer = timer
    }

    /// Every 100 ms while a dictation records: the microphone is drained (the 256 ms drain
    /// alone would make the text and the level late), then the dictation said.
    func dictationTick() {
        qosObserver?("tick", qos_class_self())
        guard let recording = dictation, !stopped else { return }
        if case .track = recording.source { drainMicrophone(now: env.clock.anchor().continuousNs) }
        serviceDictation(progress: true)
    }

    /// After a drain: what the drain gave is written, the tail ended, the progress said.
    func serviceDictation(progress: Bool) {
        guard let recording = dictation else { return }
        if case .recorder(let recorder, _) = recording.source {
            do { _ = try recorder.drain() } catch { return finishDictation(.error) }
        }
        do { try recording.flush() } catch { return finishDictation(.error) }
        if zones.heldMicrophone { recording.held = true }
        if progress {
            emit(.dictationProgress(DictationProgressEvent(
                dictationId: recording.id, samples: recording.samples, level: (recording.takeLevel() * 1_000).rounded() / 1_000, speech: recording.speechNow,
                isPrivate: recording.isPrivate, held: recording.held
            )))
        }
        let now = env.clock.anchor().continuousNs
        let ended: DictationStopReason = recording.reachedLimit ? .limit : .stop
        if recording.tailDone { return finishDictation(ended) }
        if let stop = recording.stopRequested {
            // No audio came for the tail (a stalled microphone): end with what there is.
            if now > stop.ns, now - stop.ns > 1_500_000_000 { finishDictation(ended) }
        } else if now > recording.startedNs, Double(now - recording.startedNs) / 1e9 >= options.dictationMaxSeconds {
            recording.requestStop(nowNs: now, limit: true)
        }
    }

    /// Closes the file, gives the microphone back as it was, and says why it ended.
    func finishDictation(_ reason: DictationStopReason) {
        guard let recording = dictation else { return }
        dictation = nil
        recording.timer?.cancel()
        recording.timer = nil
        switch recording.source {
        case .track(let processor):
            processor.dictationSink = nil
        case .recorder(let recorder, _):
            _ = try? recorder.stop()
        }
        recording.close()
        if recording.unmutedInput, micMuted, (try? hal.setProcessInputMute(true)) == nil {
            // As a pause whose mute fails: the microphone stops.
            stopMicrophone(reason: paused.microphone ? .paused : .held)
        }
        if let start = recording.listenStart {
            emit(.listen(dictationListen(recording.id, .ended, at: recording.listenEnd ?? start)))
        }
        if zones.heldMicrophone { recording.held = true }
        emit(.dictationStopped(DictationStoppedEvent(
            dictationId: recording.id, samples: recording.samples, speechHeard: recording.speechHeard, reason: reason, isPrivate: recording.isPrivate,
            held: recording.held
        )))
    }

    /// The microphone track a dictation reads stopped: the dictation ends with it.
    func microphoneStopped(_ processor: TrackProcessor) {
        guard dictation?.reads(processor) == true else { return }
        finishDictation(.deviceLost)
    }

    /// A microphone opened for the dictation alone ends with it when it goes away or the
    /// helper would now choose another one.
    func dictationDevicesChanged() {
        guard let recording = dictation, case .recorder(_, let uid) = recording.source else { return }
        let decision = MicrophonePolicy.decide(
            devices: devices.devices, defaultInput: devices.defaultInput, pin: pin,
            allowedTransports: config?.microphone.allowedTransports ?? Transport.defaultAllowlist,
            callFollow: callFollow.map { CallFollowCandidate(deviceUid: $0.uid) }
        )
        guard devices.device(uid: uid)?.info.alive != true || decision.choice?.device.uid != uid else { return }
        finishDictation(.deviceLost)
    }

    /// A snapshot replays the dictation recording now and its `listen` span.
    func replayDictation(replyTo id: String) {
        guard let recording = dictation else { return }
        // As it started (its file's pre-roll); the progress says whether it is private now.
        emit(HelperEvent.dictationStarted(DictationStartedEvent(
            dictationId: recording.id, trackKey: recording.trackKey, preRollSamples: recording.preRollSamples, isPrivate: recording.startedPrivate,
            held: recording.held
        )).replying(to: id))
        if let start = recording.listenStart { emit(HelperEvent.listen(dictationListen(recording.id, .active, at: start)).replying(to: id)) }
    }

    private func dictationListen(_ id: String, _ state: ListenEvent.State, at: ClockPoint) -> ListenEvent {
        ListenEvent(listenId: id, state: state, at: at, bundleId: Self.dictationBundleId, via: .app)
    }

    // MARK: The file

    struct DictationPathError: Error, CustomStringConvertible {
        let description: String
    }

    /// `<data>/run/dictation`, created 0700 when missing, as the data directory resolves it:
    /// the path's directory must be that one, and its name a plain `.pcm` name.
    func dictationTarget(_ path: String) throws -> (directory: String, name: String) {
        let data = env.spoolRoot.deletingLastPathComponent().path(percentEncoded: false)
        guard let dataPath = Self.canonical(data) else { throw DictationPathError(description: "The data directory cannot be resolved.") }
        let base = dataPath.hasSuffix("/") ? dataPath : dataPath + "/"
        let expected = base + "run/dictation"
        for directory in [base + "run", expected] {
            var info = stat()
            if lstat(directory, &info) != 0 {
                guard errno == ENOENT, mkdir(directory, 0o700) == 0 || errno == EEXIST else {
                    throw DictationPathError(description: "Cannot create \(directory): \(String(cString: strerror(errno))).")
                }
            }
        }
        guard Self.canonical(expected) == expected else { throw DictationPathError(description: "The dictation directory leaves the data directory.") }
        let name = (path as NSString).lastPathComponent
        let parent = (path as NSString).deletingLastPathComponent
        guard WireText.isDictationPath(path), name.hasSuffix(".pcm"), name.utf8.count > 4, Self.canonical(parent) == expected else {
            throw DictationPathError(description: "A dictation file goes in \(expected).")
        }
        return (expected, name)
    }

    private static func canonical(_ path: String) -> String? {
        guard let resolved = realpath(path, nil) else { return nil }
        defer { free(resolved) }
        return String(cString: resolved)
    }
}
