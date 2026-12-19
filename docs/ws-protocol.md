# EchoSign WebSocket protocol v1

The [REST contract](openapi.yaml) defines authentication and ticket issuance. Transport follows [RFC 6455](https://www.rfc-editor.org/rfc/rfc6455.html). The application subprotocol is `echosign.v1`.

Vercel instances forward live participant events and connection replacements using encrypted PostgreSQL notifications. This requires a session-mode connection. Only active listeners receive notifications. Each participating process keeps a bounded replay buffer and mirrors final message fingerprints. A cold process with no matching cursor reports a gap. Never relay raw landmarks, bearer tokens or tickets. PostgreSQL enforces one use per ticket across API processes. An empty window returns `no_hands`. The API forwards nonempty windows to the configured private inference endpoint and reports `TEMPORARY_UNAVAILABLE` when the model cannot serve them. Final text can use its source locale with the fallback flag. Durable history requires consent from both participants.

## Connection and session

1. The operator signs in and creates a counter session. A session starts in `waiting`, and its operator may connect before mobile pairing.
2. Android scans the UTF-8 QR JSON `{"v":1,"joinCode":"lPmxWlQRvpi5iiz0s5DqKw"}` and calls `POST /v1/sessions/join`. A successful redemption changes the session to `active` and returns a mobile access token bound to that session.
3. Each participant calls `POST /v1/sessions/{sessionId}/stream-ticket` with its bearer token. Connect to `wss://{apiHost}/v1/sessions/{sessionId}/stream?ticket={ticket}` and offer `echosign.v1` in `Sec-WebSocket-Protocol`. Use `ws://` only for local development.
4. The server validates the browser Origin when present, verifies the requested subprotocol, consumes the ticket atomically, and checks participant scope. A native app can omit Origin. The browser and native client must use the configured API host. Never use an origin, hostname, or URL supplied by a QR.
5. The server sends `session.ready`. The client then sends `session.resume` before sending data. The server sends `session.resume.result`, any replay events and the latest `session.state` in that order, then the normal live stream continues.

QR and stream tickets expire after 60 and 30 seconds, respectively, capped by the session deadline. A ticket expires earlier if the bearer used to mint it expires. A new successful upgrade replaces the previous live socket for that participant with close code 4003. The previous socket can no longer mutate session state. The other participant remains connected.

The operator can rotate an unused or expired QR while the session is waiting. After pairing, the same operator and mobile participant keep their identities across reconnects. A session expires 30 minutes after creation or ends earlier by authorized REST close. Waiting sessions allow control events only. A socket cannot outlive the bearer that authorized its ticket.

Credentials and session payloads are excluded from proxy, application and client telemetry. Ticket verification uses server-side secret hashes. Log metadata can include server-generated request IDs, event types, validation outcomes, sizes and timings.

## Envelope

One UTF-8 JSON object per WebSocket text message, with a 48 KiB decoded limit before JSON validation. Binary messages are unsupported. Each record below is closed to unknown or repeated fields. Strings count Unicode code points. IDs are UUIDs. Integers are safe JSON integers. Numbers must be finite.

```json
{
  "v": 1,
  "type": "session.resume",
  "id": "495323b4-e635-4665-96d6-79de0d4e36f4",
  "sessionId": "597bd1b7-4048-4f8b-aeed-aa5c3eab5500",
  "payload": {
    "afterEventId": null
  }
}
```

Each sender assigns a new `id` to a distinct event. The session ID must match the upgraded route. A client retry reuses the same event ID and payload. The server can process the draft and final for one utterance as distinct events with a shared `messageId`.

| Event | Sender | Receiver | Delivery |
| --- | --- | --- | --- |
| `session.ready` | API | New socket | Once on each upgrade |
| `session.resume` | Operator or mobile | API | Once on each upgrade before application data |
| `session.resume.result` | API | Requesting socket | Once per resume |
| `session.state` | API | Both | A current snapshot on resume or state change |
| `session.locale.update` | Operator or mobile | API | Acknowledged and idempotent |
| `landmarks.window` | Mobile | API | Live, acknowledged and never replayed |
| `translation.result` | API | Both | Translated result replayable. Uncertain or empty result transient |
| `operator.message` | Operator | API | Interim transient. Final acknowledged and idempotent |
| `operator.message` | API | Both | Interim transient. Final replayable |
| `event.ack` | Either side | Sender of acknowledged event | No acknowledgement of an acknowledgement |
| `error` | API | Requesting socket | Transient |

## Control payloads

| Event | Required payload fields |
| --- | --- |
| `session.ready` | `role` as `operator` or `mobile`, `session` matching REST `Session`, `heartbeatIntervalMs` equal to 20000, `maxMessageBytes` equal to 49152 |
| `session.resume` | `afterEventId` as UUID of the latest applied replayable server event or null on the first connect |
| `session.resume.result` | `status` as `ok` or `gap` |
| `session.state` | `session` matching REST `Session` |
| `session.locale.update` | `locale` as `ru` or `ky` |
| `event.ack` | `eventId` as UUID and `status` as `accepted` or `duplicate` |
| `error` | `code` from the table below, `message` of up to 300 characters, `eventId` as correlated UUID or null, `retryable` as boolean |

Each participant updates its own displayed reply language only. The server orders language updates against pending requests and snapshots the two effective locales when accepting a final operator message or a landmark window. Late model results use those original locales. No reconnection is needed for a locale switch.

## Landmark windows

`landmarks.window` requires this payload.

| Field | Type and validation |
| --- | --- |
| `seq` | Integer from 0 through 2147483647. Strictly increasing in a mobile participant's session, including across a reconnect |
| `captureStartMs` | Nonnegative monotonic integer in milliseconds from the start of this mobile session |
| `durationMs` | Integer equal to 500 |
| `captureFormat` | String equal to `mediapipe_hands_v1` |
| `frames` | Exactly 15 ordered samples, each an object with required `left` and `right` keys |

A hand is either null or an array of exactly 21 arrays in [MediaPipe Hand Landmarker](https://developers.google.com/edge/mediapipe/solutions/vision/hand_landmarker) landmark order. A landmark is a three-number array `[x,y,z]`. Coordinates are from normalized image landmarks, with wrist-relative depth. Use the upright sensor image for inference, keep anatomical left and right stable, and mirror only the preview. Correct detector handedness if the actual detector input is mirrored. Each coordinate must be in `[-2,2]`, rounded to at most four decimal places. Mark the whole hand null when detection is missing or any coordinate is invalid.

Sample on a 30 Hz grid spanning one capture window, with slot offsets `floor(i * 1000 / 30)` ms for indices 0 through 14. Assign a captured frame to the slot containing its monotonic offset. For multiple frames in a slot, keep the most recent. Each captured frame can occupy only its own slot. A missed sample uses `{"left":null,"right":null}`. Advance sequence and timestamps even when a window is dropped because of network pressure.

On a camera restart within the same session, keep the monotonic session origin and the increasing sequence. If app state is lost, end the session and pair again. Do not infer empty windows. For an accepted window with no detected hands, return `translation.result` with `status: "no_hands"`. Android can suppress all-empty windows during idle periods.

The API accepts at most two windows per second on average, with a burst of four. It allows at most one inference in flight and one waiting window per session. When both positions are occupied, it rejects a newer window with `BACKPRESSURE`. The client drops the rejected sample and continues with current captures. The client caps its own queue at one waiting window and discards a queued window older than one second. An `event.ack` confirms server acceptance only. There is no retry or inference guarantee for a live window.

## Translation results

`translation.result` requires these fields.

| Field | Type and validation |
| --- | --- |
| `windowId` | Source event UUID |
| `seq` | Source window sequence |
| `status` | `translated`, `uncertain`, or `no_hands` |
| `locale` | Target receiver language `ru` or `ky` |
| `text` | Plain text of 1 through 1000 characters for `translated`. Null otherwise |
| `glosses` | Array of up to 16 known gloss IDs. Each ID is a string of up to 64 characters. Empty for `no_hands` |
| `confidence` | Calibrated number in `[0,1]` or null for `no_hands` |
| `reason` | `low_confidence` or `out_of_scope` for `uncertain`. Null otherwise |
| `modelVersion` | Nonempty version string of up to 64 characters. Null for `no_hands` |

The API uses the operator locale for the operator result and the mobile locale for the mobile result. Both refer to the same window. Each receiver deduplicates by event ID. Speak only a newly received, confirmed translation. For an uncertain result, request a repeat or offer manual communication. The text renderer receives only known gloss IDs and requested locale. If rendering fails, the service can use a curated phrase for the same gloss and locale. If the renderer and curated phrase both fail, send `TEMPORARY_UNAVAILABLE` and present the manual fallback. Never synthesize an uncertain or invented phrase.

Persist only aggregated operational metrics and low-confidence queue metadata by default. A queue item contains sector, locale, reason, score and model version. It contains no landmark frames, typed content, audio, video, session ID or person ID.

## Operator messages

The operator can send speech-to-text, a curated quick phrase or typed text. V1 delivers readable text to Android, where text-to-speech is optional for the user. All text renders as plain text.

Operator-to-API `operator.message` requires these fields.

| Field | Type and validation |
| --- | --- |
| `messageId` | UUID for one utterance or manual message. Use the same ID for its draft updates and final |
| `source` | `stt`, `quick_phrase`, or `typed` |
| `phase` | `interim` or `final`. Only STT can send interim |
| `locale` | Source text language `ru` or `ky`, matching the operator locale when accepted |
| `text` | Trimmed plain text of 1 through 1000 characters for STT and typed input. Null for quick phrases |
| `phraseId` | Published phrase ID for `quick_phrase`, matching the session sector. Null otherwise |

```json
{
  "v": 1,
  "type": "operator.message",
  "id": "bc9f3e27-dda0-4d12-aa27-ea556a8756eb",
  "sessionId": "597bd1b7-4048-4f8b-aeed-aa5c3eab5500",
  "payload": {
    "messageId": "cca3af23-a4aa-45d5-bc52-5ba841cb4e2a",
    "source": "stt",
    "phase": "final",
    "locale": "ru",
    "text": "Паспорт готов.",
    "phraseId": null
  }
}
```

API-to-participant `operator.message` has the same `messageId`, `source`, `phase` and `phraseId` fields. It also requires these fields.

| Field | Type and validation |
| --- | --- |
| `locale` | Language of delivered `text`, as `ru` or `ky` |
| `text` | Delivered plain text of 1 through 1000 characters |
| `sourceLocale` | Actual source language `ru` or `ky` |
| `sourceText` | Recognized, typed, or catalog text in the source language |
| `languageFallback` | Boolean set when delivery uses the original language after an unavailable translation |

The API sends interim STT updates at most four times per second and only to receivers whose target locale matches the source. Replace the visible interim text by `messageId`. A final atomically supersedes drafts and is published once. The server acknowledges accepted finals and ignores subsequent drafts for that message. A final for a different target locale uses the curated translation for quick phrases or localized final text when available. If localization fails, deliver the source text with its true locale and `languageFallback: true`. TTS uses only the returned `locale`. Raw audio is absent from the WebSocket transport.

## Reconnect and history

The server uses WebSocket control Ping every 20 seconds and closes connections without a Pong within 10 seconds. Clients reconnect after unexpected loss using fresh tickets and delays of 0.5, 1, 2, 4 and at most 8 seconds with jitter. Stop for a terminal session or an expired mobile token. An authenticated operator may refresh an expired access token before requesting a ticket.

The API retains a per-recipient replay buffer of at most 128 final operator messages and translated results for 60 seconds, in memory or a TTL-bound shared store. Send `session.resume` with the last rendered replayable event ID. If a valid anchor is still present, replay only the following events in original delivery order. With a null anchor, send available recent events from the start of the buffer. With an unknown or evicted anchor, return `gap`, then send available recent events. Show a reconnect status if a gap occurred. The first `session.state` after the resume result marks the end of replay. Send pending traffic or auto-speak only after that snapshot. A replayed event keeps its original ID. Acknowledge applied replayable events and never auto-speak replayed or already seen events.

The API deduplicates client IDs per participant for the life of the active session. Retain ID and payload hash without retaining raw landmark payloads. The same ID with new content is a conflict. Retrying a final after disconnect reuses its ID and gets a duplicate acknowledgement without another publication if it was previously accepted. A changed final with the same `messageId` is rejected. Do not retry expired windows or interim text. If final persistence is enabled, commit the durable message and deduplication state atomically before acknowledging acceptance.

The temporary replay buffer and in-flight samples are dropped when a session ends. The optional REST text history is off by default and requires independent consent from both participants. It includes final text only and expires per message after at most 24 hours. Contributions use a separately recorded sample and a separate opt-in. Audio, video and in-call frames are excluded from contribution records.

## Failure behavior

A failed HTTP upgrade can return 400 for a missing or unknown subprotocol, 401 for an invalid or used ticket, 403 for a rejected browser Origin, 404 for an inaccessible session, 409 for a terminal session, or 429 with `Retry-After` for rate limiting. Treat failed upgrades as credential-consuming and obtain a fresh ticket after recovery. A browser can use the REST session resource to confirm state if it cannot inspect the failed handshake.

| WS error code | Meaning | Client action |
| --- | --- | --- |
| `INVALID_MESSAGE` | Envelope or payload fails validation | Fix input. Repeated invalid messages close the connection |
| `FORBIDDEN_EVENT` | Participant role or pairing state does not permit the event | Update UI state and send only allowed events |
| `CONFLICT` | Event ID, window sequence or final message conflicts with accepted state | Drop the event and inspect current state |
| `BACKPRESSURE` | Inference queue is full or input exceeds event rate | Drop live data. Retry a pending final using its original ID after a bounded delay |
| `TEMPORARY_UNAVAILABLE` | Inference, localization or required internal dependency failed | Show manual fallback. Keep the session available if possible |
| `SESSION_ENDED` | Session closed or expired | Stop capture immediately, then close |

| Close code | Meaning |
| --- | --- |
| 1000 | Normal close |
| 1003 | Binary message unsupported |
| 1008 | Invalid session scope or repeated protocol violations |
| 1009 | Decoded message exceeds 48 KiB |
| 1011 | Unrecoverable server failure |
| 4001 | Terminal session |
| 4002 | Authentication expired or revoked |
| 4003 | Participant connection replaced by a newer socket |
