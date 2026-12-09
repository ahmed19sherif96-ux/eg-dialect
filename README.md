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
- **Voice (ElevenLabs, required):** set `ELEVENLABS_API_KEY` and `ELEVENLABS_VOICES` (voice IDs, e.g. `عمر:abc123,منى:def456`) in `.env`. For English, set `ELEVENLABS_VOICES_EN` (e.g. `Sam:abc123`) and optionally `ELEVENLABS_MODEL_EN`. `web/tts-player.ts` speaks each sentence through the server's `/api/tts` proxy (`server/tts.ts`, model `eleven_flash_v2_5`). The API key stays on the server. Known limit: if the caller interrupts after the model has finished writing its reply, the model still assumes the whole reply was heard.
- **Models:** `TEXT_MODEL` (default `gpt-6-luna`), `TEXT_REASONING_EFFORT` (default `none`; try `low` if the agent makes ordering mistakes), `TRANSCRIBE_MODEL` (default `gpt-transcribe`).
- **Turn-taking:** adjust `turn_detection` in `server/handlers.ts` and `NORMAL_SILENCE_MS` / `PHONE_SILENCE_MS` in `web/main.ts`.

## Next steps after the POC
Phone line (Twilio or SIP; the SDK ships a SIP transport), a real POS or database, the menu from a CMS, and call recording and analytics.
# egyptionDialect
# eg-dialect
