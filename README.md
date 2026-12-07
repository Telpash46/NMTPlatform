# NMT Platform

A full-stack practice platform for the Ukrainian National Multi-Subject Test (NMT). The project combines a student-facing testing interface, an administrator workspace, MongoDB-backed sessions and users, JSON question banks, answer scoring, and export utilities.

> This repository contains the backend and the bundled web client. The Express server serves the client from `public/` and exposes the application API from the same process.

## Highlights

- Student login and exam access control
- NMT sessions with two timed blocks and an inter-block break
- Question bank support for multiple subjects and test variants
- Variant 1 and Variant 2 content loading
- Admin-created variants with a "single subject" toggle: any subject, no fallback to other variants
- Autosaving answers during an active session
- Result calculation and score breakdowns
- Fullscreen-exit tracking and session invalidation support
- Admin result review, manual grading, timer control, and session management
- Student import and XLSX result/answer exports
- PDF and reference-material delivery through the web server

## Architecture

```mermaid
flowchart LR
    Browser[Student or admin browser] --> Express[Express server]
    Express --> Client[public/ web client]
    Express --> API[REST API]
    API --> Mongo[(MongoDB)]
    API --> Banks[data/question_bank JSON]
    API --> Scoring[services/scoringService.js]
    Express --> Ref[docs/ref reference materials]
```

## Requirements

- Node.js 20 or newer (matches `pdfmake@0.3.7`; older runtimes may fail on its dependencies)
- npm
- MongoDB 6 or newer, either local or hosted
- A populated `.env` file

## Quick Start

```bash
npm install
npm start
```

The server listens on `http://localhost:80` by default. Set `PORT` in `.env` when port 80 is unavailable, for example `PORT=3000`.

Open the application at:

```text
http://localhost:3000/
```

When using the default port, use `http://localhost/` instead.


### Configuration notes

- Use of .env file is mandatory. You can create it from the example file: .env.example
- `PASSWORD_ENCRYPTION_KEY` (32+ characters) is required. Administrator passwords are stored as scrypt hashes; student passwords are encrypted with AES-256-GCM so the admin panel can still show them and print login cards. On the first start with the key, existing plain-text passwords are converted. Older versions of the application cannot sign in with converted passwords, so back up the database first. If the key is lost, student passwords must be reset.

## Application Flow

1. The server connects to MongoDB.
2. Users and subjects are seeded from the repository data/configuration.
3. Question banks are loaded and cached in memory.
4. The static web client is served from `public/`.
5. Students authenticate, start a session, answer questions, and submit the session.
6. Administrators review results, adjust grading where required, manage active sessions, and export reports.

Each session stores a question snapshot and answer state, which helps preserve the content shown to a student even when source question-bank files change later.

## API Overview

### Authentication and questions

| Method | Endpoint | Purpose |
| --- | --- | --- |
| `POST` | `/login` | Authenticate a student or administrator |
| `GET` | `/questions` | Load questions for a session and selected variant |
| `GET` | `/exam-status` | Read the public exam access status |

### Student sessions

| Method | Endpoint | Purpose |
| --- | --- | --- |
| `POST` | `/start-session` | Create a testing session |
| `GET` | `/session/:id` | Read a session |
| `POST` | `/save-answer` | Save an answer |
| `POST` | `/update-block` | Update the active block |
| `POST` | `/finish-block1` | Finish the first block |
| `POST` | `/start-block2` | Start the second block |
| `POST` | `/finish-session` | Finish the complete session |
| `GET` | `/result/:sessionId` | Read a finished result |
| `POST` | `/report-fullscreen-exit` | Record a fullscreen exit |
| `POST` | `/update-elective-subject` | Update the selected elective subject |

### Administration

| Method | Endpoint | Purpose |
| --- | --- | --- |
| `GET` | `/admin/results` | List results |
| `GET` | `/admin/results/:sessionId/details` | Read detailed session results |
| `GET` | `/admin/active-sessions` | List active sessions |
| `POST` | `/admin/active-sessions/:sessionId/finish` | Finish an active session |
| `POST` | `/admin/results/:sessionId/grade-question` | Grade one question manually |
| `POST` | `/admin/results/:sessionId/grade-question-pair` | Grade a question pair |
| `POST` | `/admin/results/:sessionId/review-question` | Mark a question for review |
| `POST` | `/admin/results/recalculate-finished` | Recalculate finished results |
| `POST` | `/admin/results/mark-question-correct` | Mark a question correct globally |
| `DELETE` | `/admin/results/:sessionId` | Delete a result |
| `GET` | `/admin/students` | List students |
| `POST` | `/admin/students/import` | Import students |
| `GET` | `/admin/export/results.xlsx` | Export results to XLSX |
| `GET` | `/admin/export/answers.xlsx` | Export answers to XLSX |
| `GET` | `/admin/exam-settings` | Read exam settings |
| `POST` | `/admin/exam-settings` | Update exam settings |
| `POST` | `/admin/set-timer` | Adjust an active timer |
| `POST` | `/admin/test-builder/import/parse` | Parse an uploaded DOCX/DOC/PDF into question drafts (no DB writes) |
| `POST` | `/admin/test-builder/import/questions` | Save reviewed question drafts into a custom variant |

## Question Banks and Data

- `data/question_bank/` contains the primary JSON question banks.
- `data/question_bank_variant2/` contains Variant 2 material and overrides.
- `data/test_structure.json` describes the test structure used by the seed/import helpers.
- `data/users.json` and related JSON files support local seeding and import workflows.
- `docs/ref/` contains reference materials exposed at `/ref/`.
- The question-bank loader assigns stable IDs in the form `<file-stem>_<number>` and caches the merged result during the process lifetime.
- A custom variant can be switched to "single subject" mode in «Створення тестів». Such a session contains only that subject's questions from the same variant — no required subjects, no JSON-bank merge, and no substitution from another variant. Each variant also has its own timer duration (1–360 minutes), configured in the same dialog and snapshotted into every session.
- A custom variant can also be filled from a `.docx`, `.doc`, or `.pdf` file via **«Імпорт DOCX / DOC / PDF»** in the variant panel. Text is extracted on the server; if `GROQ_API_KEY` is configured, Groq parses questions/options/correct answers, otherwise a heuristic parser is used. The result is shown in an editable preview before the **Імпорт** button writes questions into the variant. Set `QUESTION_IMPORT_AI=off` to force heuristic parsing. The default model is `openai/gpt-oss-20b`. The Groq call is bounded by `GROQ_TIMEOUT_MS` (8000 ms), `GROQ_MAX_TOKENS` (2000) and `GROQ_MAX_TEXT_CHARS` (10000) so the request fits both the Vercel function time limit and the 8000 TPM cap of Groq's free tier (input tokens + reserved output tokens); raising these requires Groq Dev Tier. `GROQ_REASONING_EFFORT` defaults to `low` (allowed: `low`, `medium`, `high`) because gpt-oss is a reasoning model: with `medium` it can spend the whole output budget on internal reasoning and return an empty `content`, which looks like "AI не повернув JSON". If the AI times out, is rate-limited, or the document is too large, the endpoint automatically falls back to the heuristic parser instead of returning a 500. PDF extraction uses `pdftotext` when available, with a stream-level fallback that rejects binary garbage; `.doc` uses `antiword`/`catdoc`/LibreOffice when available.

The `data/` directory is ignored by Git in this working copy. Restore or provide the required data files before starting a fresh deployment.

## Useful Commands

| Command | Description |
| --- | --- |
| `npm start` | Start the HTTP/HTTPS application server |
| `npm run import:questions` | Import the default question data |
| `npm run import:questions:ukr` | Import Ukrainian language questions |
| `npm run import:questions:history` | Import history questions |
| `npm run import:questions:english` | Import English questions |
| `npm run import:questions:physics` | Import physics questions |
| `npm run import:questions:chemistry` | Import chemistry questions |
| `npm run import:questions:geography` | Import geography questions |
| `npm run import:questions:variant2` | Import Variant 2 data |
| `npm run sync:physics-v1-from-v2` | Synchronize physics Variant 1 data from Variant 2 |
| `npm run generate:answer-pdfs` | Generate answer-key PDFs |
| `npm run test:scoring` | Run the scoring check script |
| `npm run smoke:variants` | Run the variant smoke check |

Import and synchronization commands can modify database content. Run them against the intended MongoDB database and back up production data first.

## Project Layout

```text
config/          MongoDB and application configuration
controllers/     Request handlers for auth, questions, sessions, and admin tools
data/            Question banks, seed data, and generated exports
helpers/         Question loading, normalization, access, and import helpers
models/          Mongoose models for users, subjects, questions, and sessions
public/          Student/admin web client and static assets
routes/          Express route definitions
scripts/         Import, synchronization, audit, export, and diagnostic utilities
services/        Shared domain services, including scoring
docs/ref/        Reference materials served by the application
server.js        Application bootstrap and HTTP/HTTPS server
```

## Development Notes

- The project uses CommonJS modules (`require`/`module.exports`).
- Static HTML, JavaScript, CSS, and JSON files are served with development cache prevention enabled outside production.
- The server can serve reference PDFs inline from `/ref/` for use in the test interface.
- There is currently no configured automated test command in `package.json`; the repository relies on focused scripts such as `test:scoring` and `smoke:variants` for checks.

## Deployment Checklist

- Set a production `MONGODB_URI` and a non-default `PORT`.
- Replace development authentication and configure proper admin authorization.
- Keep `.env`, TLS keys, certificates, and generated data outside version control.
- Verify both question-bank directories are present on the host.
- Confirm `docs/ref/` contains the reference files expected by the client.
- Run scoring and variant smoke checks against a staging database.
- Keep `pdfmake` pinned to `0.3.7` and the `fontkit` override at `2.0.4`. Newer `pdfmake` releases pull `pdfkit@0.21` + `fontkit@3` (pure ESM), which breaks `require()` on Node runtimes without `require(esm)` support and can crash the whole app at cold start.
- Use HTTPS and restrict access to administrative endpoints at the network and application layers.
