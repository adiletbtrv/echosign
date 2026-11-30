# ADR 0001: Stream hand landmarks from the edge

- Status: Accepted
- Date: 2026-11-29
- Scope: EchoSign v1 live counter sessions

## Context

The Android client must keep signing usable on ordinary mobile hardware and constrained networks at public service, healthcare, and banking counters. The operator and mobile participant need low-latency feedback for a restricted RSL vocabulary. Raw video would expose faces, backgrounds and documents and would require server-side video ingress and decoding. The model needs timed hand movement, consistent left/right mapping and a missing-data signal.

MediaPipe returns 21 landmarks with three coordinates for each detected hand. EchoSign uses normalized image landmarks and wrist-relative depth. [MediaPipe Hand Landmarker](https://developers.google.com/edge/mediapipe/solutions/vision/hand_landmarker)

## Decision

Android uses CameraX and MediaPipe Hand Landmarker to extract hands locally. It samples 15 frame slots at nominal 30 Hz in each 500 ms window, with each anatomical hand represented by 21 ordered coordinate triples or null. It sends compact JSON over the session-scoped WebSocket defined in the [WebSocket protocol](../ws-protocol.md). Camera frames stay on the device.

The API owns QR redemption, participant roles, rate limits, ordering and fan-out. The model service receives validated, time-bounded inputs via a private service connection. It classifies a limited vocabulary and abstains below a threshold calibrated on held-out users. A locale-specific phrase layer converts validated gloss IDs to readable Russian or Kyrgyz. When confidence is low, the interface asks the visitor to repeat the gesture or offers help from the operator.

The inference service may retain a short in-memory sequence of adjacent windows within a session when a sign is longer than 500 ms. That context is bounded, expires with the session and resets when continuity is lost. Window cadence controls transmission and scheduling. A single window need not represent a complete sign.

## Impact

- A nominal window adds up to 500 ms of capture latency, plus processing time and network delay. One inference in flight and one queued window bound the backlog. Losing connectivity pauses live interpretation, while offline phrase cards remain available.
- Each full two-hand window contains 1,890 numeric coordinates. JSON size depends on numeral length, hand presence and framing. A target of around 15 KB/s needs measurement and may require a different encoding. Measure application bytes and transport bytes separately in one- and two-hand runs. The v1 decoded message ceiling is 48 KiB.
- Hands alone omit face, body pose and situational cues. The launch vocabulary favors validated hand-dominant signs. Report accuracy and rejection by class and by held-out signer, and track missing-hand rates. Collect stage timings from capture through visible text and report P50 and P95 under mobile network conditions.
- Live samples are transient. Final text history requires independent consent from both participants and has a 24-hour limit. Separately consented contribution recordings are excluded from live session storage and reviewed before any training export.

## Options considered

| Option | Reason for v1 decision |
| --- | --- |
| Video streaming over WebRTC or WebSocket | Preserves more cues, with higher media exposure and server decoding requirements. |
| Fully on-device recognition | Keeps inference independent of network quality. Rolling out model updates and testing low-end device performance would consume more of the launch window. |
| Smaller binary landmark frames | Potentially improves wire efficiency. Adopt only after evaluating JSON on target devices and networks. A format change needs its own negotiated protocol version. |
| Client-only recognition of basic signs plus cloud translation | Adds separate client and service confidence thresholds. Revisit after model evaluation establishes a smallest reliable local vocabulary. |

Revisit the decision if held-out results show the intended vocabulary depends on non-hand cues, target devices cannot sustain local tracking, or measured latency and transport cost miss the [architecture acceptance gates](../ARCHITECTURE.md).
