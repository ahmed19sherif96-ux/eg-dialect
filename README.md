# Egyptian-Arabic Restaurant Voice Agent (POC)

Two restaurants share the app: **مطعم أبو طارق** (Egyptian Arabic) and **Smash Bros Burgers** (English). The caller picks the language before a call (العربية / English); that choice selects the restaurant, its prompt, menu, transcription language and ElevenLabs voice, and switches the page to English (left to right). The **Menu** tab shows the selected restaurant's menu. Orders, calls and returning-customer lookups are stored per restaurant (`restaurant_id`).

A browser-based call-center demo. The caller talks in Egyptian Arabic and the agent answers by voice in Egyptian dialect, takes the order with tools, and submits it to a mock backend.

Pipeline for each turn:
1. **Speech to text:** an OpenAI Realtime *transcription* session (`gpt-transcribe`, over WebRTC) detects when the caller stops talking and transcribes what they said.
2. **Reply:** a cheap text model (`gpt-6-luna`, Responses API, reasoning off) writes the reply and calls the order tools.
3. **Text to speech:** ElevenLabs speaks the reply sentence by sentence.

## Run
```bash
npm install
cp .env.example .env     # then put your OpenAI and ElevenLabs keys in .env
npm run dev
```
Open http://localhost:5173, click **ابدأ المكالمة** (Start call), allow the microphone, and start talking.

Try: "عايز اتنين كشري كبير وبيبسي" → "بكام الحساب؟" → give a name, phone, and address → confirm.
Placed orders are printed in the server terminal and listed at `GET http://localhost:3001/api/orders`.

## Layout
| Path | Purpose |
|---|---|
| `server/index.ts` | Express: `/api/session` mints a 10-minute transcription-session key; `/api/chat` streams one reply from the text model; `/api/tts`; `/api/menu`; `/api/orders` (re-prices the order on the server) |
| `server/agent.ts` | Agent persona and dialect instructions (written in Egyptian Arabic) and the tool schemas the model sees |
| `server/chat.ts` | Calls the text model and streams its reply to the browser |
| `server/menu.ts` | Mock menu and prices (EGP), shared by server and browser |
| `server/burger.ts` | The English burger restaurant's menu, prices and delivery areas |
| `server/restaurants.ts` | Registry of both restaurants (language, menu, fees), shared by server and browser |
| `server/agent-en.ts` | English prompt for the burger restaurant (examples in `web/examples/en.ts`) |
| `web/restaurant.ts` | The selected restaurant and the page's Arabic/English labels |
| `web/tools.ts` | The tools themselves (`add_item`, `remove_item`, `save_phone`, `place_order`, ...), run in the browser |
| `web/conversation.ts` | Turn loop: history → `/api/chat` → run tool calls → repeat until the model answers |
| `web/transcriber.ts` | WebRTC connection to the Realtime transcription session |
| `web/main.ts` | Call start/end, barge-in, idle hang-up, transcript and order panel |
| `web/order-state.ts` | In-browser cart for the current call |

## Tuning
- **Dialect slipping into Modern Standard Arabic?** Add more example phrases to the instructions in `server/agent.ts`.
- **Voice (ElevenLabs, Deepgram or OpenRouter, one required):** pick the provider, then the voice, in the settings panel. Each provider has its own voice list per language in `server/voices.ts` (ElevenLabs voice IDs; Deepgram Aura model names such as `aura-2-thalia-en`). Env vars add voices without a code change: `ELEVENLABS_VOICES` / `ELEVENLABS_VOICES_EN` and `DEEPGRAM_VOICES` / `DEEPGRAM_VOICES_EN` (`name:id`, comma-separated). Keys: `ELEVENLABS_API_KEY`, `DEEPGRAM_API_KEY` (the same key as speech-to-text). A provider appears once it has a key and voices for the language. `web/tts-player.ts` speaks each sentence through the server's `/api/tts` proxy (`server/tts.ts`). **OpenRouter** (`OPENROUTER_API_KEY`) adds a Model dropdown with its text-to-speech models, each with its own voices (listed in `server/voices.ts`): `fish-audio/s3-pro:free` (fastest, ~0.3 s to first audio), `heygen/heygen-voice-1-turbo:free`, `qwen/qwen-audio-3.1-tts-flash`, `google/gemini-3.8-flash-lite-tts` and `google/gemini-3.8-flash-tts` (~1–2.5 s to first audio). These models only speak; the caller's speech and the replies still come from the speech-to-text and text models. Gemini and Qwen are asked for a Cairene Egyptian accent. Fish and HeyGen send 44.1 kHz audio, the others 24 kHz; the server passes the rate on and the player follows it. The speed setting applies to ElevenLabs, Qwen and Fish. The API keys stay on the server. Known limit: if the caller interrupts after the model has finished writing its reply, the model still assumes the whole reply was heard.
- **Models:** `TEXT_MODEL` (default `gpt-6-luna`), `TEXT_REASONING_EFFORT` (default `none`; try `low` if the agent makes ordering mistakes), `TEXT_REASONING_EFFORT_EN` (English agent, default `low`), `TRANSCRIBE_MODEL` (default `gpt-transcribe`).
- **Settings panel (⚙️ in the header):** language, text model (OpenAI or OpenRouter), speech-to-text (Deepgram, OpenAI or OpenRouter) and voice. Providers appear once their key is set (`OPENAI_API_KEY`, `OPENROUTER_API_KEY`, `DEEPGRAM_API_KEY`); model lists are in `server/llm.ts` and `server/stt.ts`. OpenRouter speech-to-text is per turn, not live: the browser detects when the caller stops talking and sends that clip through `/api/transcribe`, so replies come about a second later.
- **Turn-taking:** adjust `turn_detection` in `server/handlers.ts` and `NORMAL_SILENCE_MS` / `PHONE_SILENCE_MS` in `web/main.ts`.

## Next steps after the POC
Phone line (Twilio or SIP; the SDK ships a SIP transport), a real POS or database, the menu from a CMS, and call recording and analytics.
# egyptionDialect
# eg-dialect
