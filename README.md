# Egyptian-Arabic Restaurant Voice Agent (POC)

Two restaurants share the app: **مطعم أبو طارق** (Egyptian Arabic) and **Smash Bros Burgers** (English). The caller picks the language before a call (العربية / English); that choice selects the restaurant, its prompt, menu, transcription language and ElevenLabs voice, and switches the page to English (left to right). The **Menu** tab shows the selected restaurant's menu. Orders, calls and returning-customer lookups are stored per restaurant (`restaurant_id`).

A browser-based call-center demo. The caller talks in Egyptian Arabic and the agent answers by voice in Egyptian dialect, takes the order with tools, and submits it to a mock backend.

Two call flows, picked under **Call mode** in the settings panel (⚙️):

**Pipeline** (default), for each turn:
1. **Speech to text:** an OpenAI Realtime *transcription* session (`gpt-transcribe`, over WebRTC), Deepgram or OpenRouter detects when the caller stops talking and transcribes what they said.
2. **Reply:** a cheap text model (`gpt-6-luna`, Responses API, reasoning off) writes the reply and calls the order tools.
3. **Text to speech:** ElevenLabs, Deepgram or OpenRouter speaks the reply sentence by sentence.

**Realtime** (speech to speech): one OpenAI Realtime session (`gpt-realtime-2.1` by default, over WebRTC) hears the caller and answers in its own voice. The server sets the prompt, tools and voice when it mints the session. The tools run in the browser, the same as in the pipeline. Pick the model and the voice (`marin`, `cedar`, ...) in the ⚡ Realtime section. Needs only `OPENAI_API_KEY`.

## Run
```bash
npm install
cp .env.example .env     # then put your OpenAI and ElevenLabs keys in .env
npm run dev
```
Open http://localhost:5173, click **ابدأ المكالمة** (Start call), allow the microphone, and start talking.

Try: "عايز اتنين كشري كبير وبيبسي" → "بكام الحساب؟" → give a name and address → confirm (type your mobile number before starting the call; returning numbers are greeted by name).
Placed orders are printed in the server terminal and listed at `GET http://localhost:3001/api/orders`.

## Add your business
The **➕ Add your business** button opens a five-step form, so any business (a clinic, a salon, a shop...) can get its own call agent without code:
1. **Business:** name, type, call language (Egyptian Arabic or English), and a description, typed or uploaded.
2. **Documents:** price lists, menus, FAQs, policies. Upload PDF, DOCX or TXT files, or type.
3. **Real calls:** samples of past calls, typed, uploaded as documents, or as recordings (MP3/WAV/M4A, transcribed with `BUSINESS_TRANSCRIBE_MODEL`).
4. **Write the prompt:** an AI (`BUSINESS_GEN_MODEL`, default `TEXT_MODEL`, reasoning `BUSINESS_GEN_REASONING`, default `medium`) reads everything and writes the agent's prompt with `{{variables}}`, the agent's name, the greetings, and a catalog when there is a price list of orderable items.
5. **Review:** edit the prompt and every variable's value (each has a hint). The built-in variables (`{{business_name}}`, `{{agent_name}}`, `{{greeting}}`, `{{today}}`, `{{now}}`...) are shown read-only, and so are the fixed system rules added after the prompt (speech format, tools, safety). **Save** switches the page to the new business's call screen.

Saved businesses appear in the business picker in ⚙️ Settings for everyone with the demo passcode. **✏️ Edit business** reopens the form. On calls, a custom business's agent can save a request for the team (`take_request`: bookings, callbacks, inquiries; listed in History) or transfer to a human. With a catalog it also takes orders with the same tools as the restaurants (delivery tools only if it delivers).

Storage: `businesses` and `requests` tables (Postgres), or in memory without `DATABASE_URL`. Uploads go to the server as base64 JSON, up to 8 MB per file. On Vercel the request body is capped at about 4.5 MB, so long recordings need the Express server (`npm start`, e.g. on Render).

## Layout
| Path | Purpose |
|---|---|
| **Shared** | |
| `server/index.ts` | Express routes: `/api/session` (pipeline), `/api/realtime-session` (realtime), `/api/chat`, `/api/tts`, `/api/transcribe`, `/api/menu`, `/api/orders` (re-prices the order on the server), `/api/customer`, `/api/call-end` |
| `server/handlers.ts` | Request handlers shared by Express and the Vercel functions (`api/*.ts`), and `/api/config` |
| `server/agent.ts`, `server/agent-en.ts` | Prompts (Arabic / English), with a pipeline version and a realtime version of each, and the tool schemas the model sees |
| `server/menu.ts`, `server/burger.ts`, `server/restaurants.ts` | Menus, prices, delivery areas; registry of both restaurants |
| `server/timings.ts`, `server/transcribe-keywords.ts`, `server/rate-limit.ts` | Every timing value; vocabulary hints for speech-to-text; per-IP call limit |
| `web/main.ts` | The caller's mobile number (mandatory before a call; looked up / added via `/api/customer`), call start/end, idle hang-up, transcript, order panel, tabs |
| `web/settings.ts` | The ⚙️ settings panel: language, call mode, and each flow's models and voices |
| `web/call-flow.ts` | The `CallFlow` interface both flows implement |
| `web/tools.ts` | The tools (`add_item`, `check_delivery_area`, `place_order`, ...), run in the browser by both flows |
| `web/order-state.ts`, `web/restaurant.ts`, `web/call-log.ts` | In-browser cart; selected restaurant and UI labels; call summary log |
| **Add your business** | |
| `server/businesses.ts` | Custom businesses and caller requests: validation, storage, cache, `resolveRestaurant` |
| `server/business/` | `prompt.ts` (variables, rendering, fixed system rules; shared with the browser), `extract.ts` (PDF/DOCX/TXT/audio to text), `generate.ts` (the AI that writes the prompt), `handlers.ts` (`/api/business-extract`, `/api/business-generate`, `/api/businesses`, `/api/requests`) |
| `server/speech-notes.ts` | The "replies are spoken" notes appended to every prompt |
| `web/business-wizard.ts` | The add/edit form |
| **Pipeline** | |
| `server/pipeline/` | `chat.ts` (text model, streamed), `llm.ts` (text models), `stt.ts` (speech-to-text models), `tts.ts` + `voices.ts` (text-to-speech) |
| `web/pipeline/` | `pipeline-call.ts` (the flow), `conversation.ts` (turn loop over `/api/chat`), `transcriber.ts`, `tts-player.ts` |
| **Realtime** | |
| `server/realtime/session.ts` | Models and voices offered, and the session mint (prompt, tools and voice set on the server) |
| `web/realtime/realtime-call.ts` | WebRTC connection, transcript, and tool calls for the realtime flow |

## Tuning
- **Dialect slipping into Modern Standard Arabic?** Add more example phrases to the instructions in `server/agent.ts`.
- **Voice (ElevenLabs, Deepgram or OpenRouter, one required):** pick the provider, then the voice, in the settings panel. Each provider has its own voice list per language in `server/pipeline/voices.ts` (ElevenLabs voice IDs; Deepgram Aura model names such as `aura-2-thalia-en`). Env vars add voices without a code change: `ELEVENLABS_VOICES` / `ELEVENLABS_VOICES_EN` and `DEEPGRAM_VOICES` / `DEEPGRAM_VOICES_EN` (`name:id`, comma-separated). Keys: `ELEVENLABS_API_KEY`, `DEEPGRAM_API_KEY` (the same key as speech-to-text). A provider appears once it has a key and voices for the language. `web/pipeline/tts-player.ts` speaks each sentence through the server's `/api/tts` proxy (`server/pipeline/tts.ts`). **OpenRouter** (`OPENROUTER_API_KEY`) adds a Model dropdown with its text-to-speech models, each with its own voices (listed in `server/pipeline/voices.ts`): `fish-audio/s3-pro:free` (fastest, ~0.3 s to first audio), `heygen/heygen-voice-1-turbo:free`, `qwen/qwen-audio-3.1-tts-flash`, `google/gemini-3.8-flash-lite-tts` and `google/gemini-3.8-flash-tts` (~1–2.5 s to first audio). These models only speak; the caller's speech and the replies still come from the speech-to-text and text models. Gemini and Qwen are asked for a Cairene Egyptian accent. Fish and HeyGen send 44.1 kHz audio, the others 24 kHz; the server passes the rate on and the player follows it. The speed setting applies to ElevenLabs, Qwen and Fish. The API keys stay on the server. Known limit: if the caller interrupts after the model has finished writing its reply, the model still assumes the whole reply was heard.
- **Models:** `TEXT_MODEL` (default `gpt-6-luna`), `TEXT_REASONING_EFFORT` (default `none`; try `low` if the agent makes ordering mistakes), `TEXT_REASONING_EFFORT_EN` (English agent, default `low`), `TRANSCRIBE_MODEL` (default `gpt-transcribe`).
- **Settings panel (⚙️ in the header):** language, text model (OpenAI or OpenRouter), speech-to-text (Deepgram, OpenAI or OpenRouter) and voice. Providers appear once their key is set (`OPENAI_API_KEY`, `OPENROUTER_API_KEY`, `DEEPGRAM_API_KEY`); model lists are in `server/pipeline/llm.ts` and `server/pipeline/stt.ts`. OpenRouter speech-to-text is per turn, not live: the browser detects when the caller stops talking and sends that clip through `/api/transcribe`, so replies come about a second later.
- **Realtime:** `REALTIME_MODEL` (default `gpt-realtime-2.1`), `REALTIME_MODELS` (extra models for the dropdown, comma-separated). The caller's transcript in this mode comes from `TRANSCRIBE_MODEL` and is for display and the call log only, since the model hears the audio itself.
- **Turn-taking:** adjust `turnDetection` in `server/timings.ts` and `NORMAL_SILENCE_MS` there.

## Next steps after the POC
Phone line (Twilio or SIP; the SDK ships a SIP transport), a real POS or database, the menu from a CMS, and call recording and analytics.
# egyptionDialect
# eg-dialect
