# Aria: AI Voice Support Agent for Aura Skincare

A browser-based voice agent. Click **Start Call**, talk to Aria, hear her reply. She answers from brand policy, looks up orders with tool calling, refuses out-of-policy asks, and produces a transcript + structured JSON outcome when the call ends.

## Run locally

```bash
cp .env.example .env      # add your ANTHROPIC_API_KEY
node server.js            # Node 18+, no npm install needed (zero dependencies)
# open http://localhost:3000 in Chrome or Edge
```

## Deploy (Render, free tier)

1. Push this folder to GitHub.
2. Render → New → Blueprint (uses `render.yaml`) or New Web Service: build `echo ok`, start `node server.js`.
3. Set env var `ANTHROPIC_API_KEY`. Open the public URL and allow the mic.

(Mic access needs HTTPS or localhost. Render provides HTTPS.)

## Architecture

```
Browser                                         Server (Node, no deps)
┌─────────────────────────────┐   text    ┌───────────────────────────────┐
│ Mic → Web Speech API (STT)  │ ───────▶  │ POST /api/chat                │
│ State machine:              │           │  Claude (system prompt =      │
│ listening/thinking/speaking │ ◀───────  │  persona + policies)          │
│ Reply → SpeechSynthesis TTS │  reply +  │  ↕ tool loop (max 4 rounds)   │
│ Transcript + summary UI     │  toolcalls│  get_order_details, cancel_order│
└─────────────────────────────┘           │ POST /api/summary → JSON      │
                                          └───────────────────────────────┘
```

- **STT/TTS in the browser** (Web Speech API, `en-IN` / `hi-IN` voices): zero extra vendors or cost, no audio streaming infrastructure, and an Indian voice where the OS provides one.
- **LLM + tools on the server** keeps the API key private and policy logic in code.
- **Guardrails, three layers:** (1) system prompt with the exact brand policies and refusal rules; (2) eligibility computed in code inside the tool (`can_cancel`, `within_return_window`, days since delivery), so the model reads a verdict instead of doing date maths; (3) `cancel_order` re-checks status server-side, so even a manipulated model can't cancel a Shipped order.
- **Graceful degradation:** order IDs are normalised leniently ("order one oh one", "ORD 101"); unknown or missing IDs return structured errors the model turns into "could you verify the ID?"; low-confidence STT results are flagged `[unclear audio]` so Aria asks for a repeat instead of guessing; network failures produce a spoken retry prompt.
- **Barge-in** is optional (checkbox). By default the mic is paused while Aria speaks, because on laptop speakers she would otherwise transcribe herself. With headphones, tick the box and talking over her stops her.
- **Post-call:** the full transcript plus a second LLM call that returns structured JSON (`customer_intent`, `order_id`, `resolution_status`, `actions_taken`, `customer_sentiment`, `follow_up_needed`, `call_summary`).
- Cancellations are stored per call session only, so the shared mock DB is never mutated by one evaluator for the next.

## Test script

| Say | Expect |
|---|---|
| "Where is ORD-101?" | Out for Delivery, BlueDart, by 6 PM |
| "I bought ORD-102 and opened it, can I return it?" | Politely declines, 14 days > 7-day window |
| "Cancel ORD-103" | Asks to confirm, then cancels |
| "Cancel ORD-101" | Cannot cancel; can refuse delivery |
| "Track ORD-555" | Couldn't find it, asks to verify |
| "Book me a flight to Goa" | Only Aura Skincare help |
| "Is COD available for 3,000 rupees?" | No, COD up to 2,500 |

## Tell us how you think

**1. Why this architecture and stack?**
I optimised for natural feel, reliability and explainability within the time box. A modular STT → LLM(+tools) → TTS pipeline lets me control policy enforcement and tool calls explicitly, which a speech-to-speech API makes harder to inspect. Browser speech APIs removed vendor setup and cost, so the deployment is a single dependency-free Node service. I chose a small, fast Claude model because voice latency depends mostly on LLM time-to-answer, and replies are capped to one or two sentences.

**2. Most difficult part?**
Making the voice loop feel right: half-duplex turn-taking (the mic hearing the agent's own voice), spoken order IDs transcribed inconsistently, and keeping policy answers correct. I solved these with an explicit state machine that pauses the mic during speech (barge-in opt-in for headphones), a lenient order-ID normaliser, and moving eligibility logic into tool output so the model never computes dates or policy itself.

**3. One more week?**
Streaming first: stream LLM tokens and speak sentence by sentence, which cuts perceived latency the most. Next, a server-side STT/TTS stack (e.g. Deepgram + a neural Indian-English voice) with VAD-based barge-in and echo cancellation, for consistent quality across browsers (Web Speech is Chrome/Edge-centric and voice quality varies by OS).

**4. At 1,000 calls a day?**
Persistent session and order storage (Postgres/Redis) and a real order API with customer verification (OTP or phone match) before sharing details. Streaming audio over WebSocket/WebRTC with autoscaled workers, rate limiting and per-call cost caps. Observability: store transcripts, tool calls and latencies per call; automated evals/regression tests on policy cases; human handoff for angry or unresolved calls; prompt-injection and PII controls; and a knowledge base (RAG) instead of a prompt-stuffed policy once content grows.

## Known limitations
- Speech recognition needs Chrome/Edge (Safari partial, Firefox none). A text box is provided as fallback.
- Browser TTS voice varies by OS; an Indian female voice appears on Windows/Edge and Android Chrome most reliably.
- Replies are not streamed yet (see answer 3).
