# EchoSign

EchoSign is a team-built accessibility project for service desks in Kyrgyzstan. Staff open a session in a web console, and visitors join from Android by scanning a one-time QR code. Staff can send text and prepared phrases. Visitors can use phrase cards offline or try the experimental recognizer for a small set of isolated Russian Sign Language gestures.

[Staging site](https://echosign-staging.vercel.app/) · [Recorded gesture examples](https://echosign-gesture-check.vercel.app/) · [Issue tracker](https://github.com/adiletbtrv/echosign/issues) · [Project board (team access)](https://github.com/users/adiletbtrv/projects/5)

## How it works

1. A staff member signs in and creates a session. The API issues a QR code that expires after 60 seconds and can be redeemed once.
2. The Android app joins and opens an authenticated WebSocket stream. The stream can resume after a brief network interruption.
3. For gesture recognition, the Android client extracts hand landmarks and sends 500 ms windows. The model returns a vocabulary match or abstains. The dictionary and model results cover Russian and Kyrgyz text.
4. A visitor can open saved phrase cards without a connection. Separately recorded gesture contributions require consent and can be withdrawn.

| Component | What it does |
| --- | --- |
| [Web](apps/web/README.md) | React and TypeScript console for staff, session controls, reports and sample review |
| [API](apps/api/README.md) | Fastify and PostgreSQL backend for staff access, QR sessions and WebSocket delivery |
| [Android](apps/mobile/README.md) | Kotlin and Compose client for QR pairing, dialogue, camera landmarks and offline cards |
| [ML](apps/ml-service/README.md) | FastAPI and ONNX Runtime service for four isolated gesture classes |

See the [architecture](docs/ARCHITECTURE.md), [OpenAPI contract](docs/openapi.yaml) and [WebSocket protocol](docs/ws-protocol.md) for details.

The web console, public site and recorded gesture demo have Russian, Kyrgyz and English interfaces. Live dialogue, prepared phrases and gesture results support Russian and Kyrgyz. See the [web guide](apps/web/README.md) for language selection and testing.

## Run the web console and API locally

Install Node.js 24 and the PostgreSQL 17 command-line tools. Add the PostgreSQL binaries to your PATH or set `PG_BIN` to their directory. From the repository root:

```sh
npm ci --prefix apps/api
npm ci --prefix apps/web
node --env-file-if-exists=.env scripts/local.mjs
```

The script creates a temporary database, applies migrations and prints the local operator credentials. Open [the local console](http://127.0.0.1:5173/#login). On shutdown, the script removes the temporary database. See the [API guide](apps/api/README.md) for standalone setup, the [Android guide](apps/mobile/README.md) for connecting a device, and the [ML guide](apps/ml-service/README.md) for loading a model.

## Verify a change

For Web, run lint, typecheck, tests and build from `apps/web`. After installing both Node applications, run the local integration smoke from the root:

```sh
node --env-file-if-exists=.env scripts/local.mjs --smoke
```

GitHub Actions checks Web, API, ML and Android. Device checks and recorded outcomes are documented in the [QA guide](docs/QA_GUIDE.md) and [release checklist](docs/RELEASE_CHECKLIST.md). Staging staff accounts are provisioned by an administrator. Use synthetic data on the public demo and in bug reports.

The [gesture demo](https://echosign-gesture-check.vercel.app/) replays selected recordings. In the reported Slovo v4 evaluation, the model recognized 21 of 23 in-vocabulary examples and produced nine false translations on 4,753 out-of-vocabulary examples. The evaluation was used to select the version. Read the [evaluation report](docs/GESTURE_CHECK.md) for the signer splits, failure cases and limits of live-camera coverage.

## Contributing

Use the [contribution guide](CONTRIBUTING.md) for branches, review and testing. The [project workflow](docs/WORKFLOW_AND_PIPELINE.md) explains how the team tracks issues and publishes releases.

The first staging integration brought together Iskak's [Android client](https://github.com/adiletbtrv/echosign/pull/22), Diana's [gesture dictionary](https://github.com/adiletbtrv/echosign/pull/24) and [dialogue scenarios](https://github.com/adiletbtrv/echosign/pull/26), Atai's [acceptance tests](https://github.com/adiletbtrv/echosign/pull/25), and Adilet's [integration work](https://github.com/adiletbtrv/echosign/pull/28). See the [contributor list](https://github.com/adiletbtrv/echosign/graphs/contributors) for the project history.

The repository is publicly viewable. The project has no published repository license. Check the separate [Slovo dataset terms](https://github.com/hukenovs/slovo/blob/main/license/en_us.pdf) before using that data.
