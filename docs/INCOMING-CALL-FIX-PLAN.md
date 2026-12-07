# Incoming Voice and Video Call Fix Plan

## Goal

Make incoming audio and video calls appear and ring promptly, require the recipient to explicitly accept, and notify recipients when the app is backgrounded or not running.

## Current problems identified

- The caller waits for microphone/camera access and local media setup before emitting `call.initiated`.
- The incoming-call listener fetches the caller profile before opening the incoming-call screen.
- An incoming SDP offer currently invokes `acceptCall` automatically and assumes every call is video.
- The Accept screen emits `call.answered` before WebRTC acceptance is complete; the WebRTC manager emits it again.
- The incoming-call screen has no ringtone playback.
- The calls gateway only delivers to currently connected sockets. The socket emitter silently drops events while disconnected.
- The HTTP calls service emits an incoming-call notification, but the mobile call flow starts through the WebSocket gateway. Confirm and unify these paths so push notification fallback is actually used.
- `.env.example` contains placeholder, empty public endpoints. Confirm deployed builds receive valid API and WebSocket URLs.

## Implementation plan

### 1. Make recipient acceptance explicit

1. Change the incoming-offer handler to save the offer and sender against the pending `callId`; it must not create media, answer SDP, or emit `call.answered`.
2. Keep the pending call's `callType` from the `call.ringing` event and use it when accepting. Do not infer the type from the offer handler.
3. On the recipient's Accept action, retrieve the pending offer and call `acceptCall` with the correct type and caller ID.
4. Move the `call.answered` emission into the successful acceptance path. Emit it once, after local media setup and SDP answer creation succeed. If setup fails, show an actionable error and leave the caller informed that the call was not accepted.
5. On Decline, call end, timeout, or navigation teardown, clear pending offer state. Ensure late offers for cleared/expired calls are ignored.

### 2. Show the incoming call immediately in the foreground

1. Navigate to the incoming-call screen as soon as `call.ringing` arrives.
2. Load caller name/avatar asynchronously after navigation; keep a safe fallback label if the profile request fails.
3. Preserve duplicate-call suppression, but remove a call from the pending set on every terminal path (accepted, declined, ended, expired, failed).
4. Add an audible ringtone while the incoming screen is active. Reuse an existing audio dependency if suitable; otherwise select and document a maintained React Native audio implementation.
5. Start and stop ringtone playback with call state: stop on Accept, Decline, end, timeout, screen removal, or app interruption. Verify loop behavior, volume, audio focus/session, and silent-mode behavior on both platforms.

**Foreground implementation note:** The mobile app reuses its existing `react-native-audio-recorder-player` dependency and bundles a short, original WAV tone for iOS and Android. Playback loops while the incoming screen is focused and the app is active, at 65% player volume; call termination, screen removal, and app `inactive`/`background` states stop it. Looping, stop, and restart are covered by a focused test. The library uses an iOS `.playAndRecord` session with speaker routing; its Android player does not explicitly request audio focus or select the ringtone audio stream. Verify audio-session/focus and silent/ringer-mode behavior on physical devices before release; these device behaviors have not been tested here.

### 3. Start signaling promptly and report failures

1. Reorder caller setup so the server receives the call invitation before awaiting local camera/microphone setup; initialize caller media while the recipient is being notified.
2. Add explicit handling if permission or media setup fails after an invitation is sent: terminate the pending server-side call, stop any partial local resources, and show the caller a clear failure.
3. Add a server acknowledgement and timeout for call initiation. Do not display a successful outgoing call state if the invitation was not accepted by the server.
4. Replace silent drops for call signaling while disconnected with a clear wait-for-connection or fail-fast path. Do not queue stale SDP/ICE messages for later delivery.
5. Add a finite ringing timeout and clean up the caller and recipient state consistently when it expires.

**Signaling implementation status:** Call initiation now waits for a server acknowledgement and fails immediately when the calls socket is disconnected. The gateway acknowledges successful call-room creation through a Socket.IO ack callback, and a 30-second timeout prevents unanswered calls from remaining active. Caller and recipient call screens close when the call state becomes ended.

### 4. Support background and terminated apps

1. Connect the WebSocket gateway's call-initiation path to the authoritative call/notification service so an incoming-call notification is not emitted only by an unrelated HTTP route.
2. Persist enough call state to validate an incoming push and recover the call after app wake-up; make duplicate socket and push delivery idempotent.
3. Implement platform-appropriate incoming-call delivery:
   - iOS: VoIP push delivery and CallKit presentation, subject to Apple's current VoIP-push requirements.
   - Android: high-priority push and an appropriate incoming-call notification/full-screen presentation, subject to Android version and notification permission requirements.
4. Register, refresh, and remove device push tokens; handle notification tap/Accept/Decline actions and reconcile them with the server's call state.
5. Keep socket delivery as the fast path for connected apps and use push as the wake-up/fallback path. Expired, rejected, or already-answered calls must not show a stale incoming-call UI.

**Background implementation status:** Call initiation persists the ringing session before sending `call.ringing` or an `incoming_call` push. The gateway persists answer, reject, end, and timeout transitions in `call_sessions`; on reconnect it restores only ringing sessions that are still inside the 30-second timeout, including after a backend restart. The `PersistGatewayCallState` migration adds conversation metadata and reconnect-query indexes and must be applied before deploying this version. The backend sends FCM pushes using Firebase Admin credentials when configured, retains active device tokens, and deactivates invalid tokens. Android foreground/background notifications use the `calls` channel and Accept/Decline actions; iOS receives FCM/APNs payload routing but native CallKit is not included until the iOS VoIP entitlement and CallKit integration are provisioned. The gateway replays `call.ringing` when a recipient's calls socket reconnects, and call notifications are cancelled by terminal call state.

### 5. Verify deployment configuration

1. Confirm production builds define valid HTTPS API and WebSocket URLs; configure the correct public WebSocket origin for the `/calls` namespace.
2. Verify both caller and recipient authenticate their calls socket with a current token and reconnect after network changes.
3. Confirm push credentials, platform entitlements/configuration, and device-token registration in each release environment. Never put signing keys or push secrets in `.env.example` or the mobile bundle.

## Focused automated tests

- **Call handler:** receiving an SDP offer alone does not accept or answer; explicit acceptance uses the stored offer, caller ID, and correct audio/video type.
- **Acceptance state:** `call.answered` is emitted exactly once and only after acceptance setup succeeds; failure does not mark the call connected.
- **Incoming UI:** the incoming screen is opened before the profile request resolves and still renders when that request fails.
- **Ringtone lifecycle:** ringtone starts for an active incoming call and stops on every terminal/interruption path.
- **WebSocket gateway:** connected recipients receive the ringing event; offline recipients trigger the push fallback; duplicate delivery is safe; expired calls cannot be accepted.
- **Caller setup:** initiation acknowledgement, media permission failure, socket disconnect, and ringing timeout all produce the correct visible outcome and clean up resources.
- Run the existing mobile and backend call-related test suites after the focused tests.

## Device acceptance matrix

Test voice and video calls on current supported iOS and Android devices in each state:

| Recipient app state | Expected result |
| --- | --- |
| Foreground | Incoming UI and ringtone start promptly; call remains unanswered until Accept |
| Background/locked | Platform incoming-call notification/UI appears; ringtone follows platform behavior; Accept and Decline work |
| Terminated | Push wakes/presents the call flow; stale or expired calls are rejected cleanly |
| Offline or reconnecting | Caller receives a clear failure or timeout; recipient does not receive a late stale ring |
| Microphone/camera permission denied | Call setup fails visibly and consistently; no call is falsely marked answered |

For the foreground path, target incoming UI and ringtone within one second of the server receiving the invitation under a healthy network. Record actual timings on devices; treat push delivery timing separately because mobile operating systems do not guarantee immediate background delivery.

## Completion criteria

- The recipient must explicitly tap Accept before any SDP answer or `call.answered` event is sent.
- Audio and video calls use the correct media type end-to-end.
- Foreground incoming UI and ringtone meet the one-second target under normal test conditions.
- Background/terminated delivery, declines, timeouts, permis
sion failures, and disconnects produce no false answered state or orphaned active call.
- Focused tests pass on mobile and backend, with iOS and Android device checks recorded.
