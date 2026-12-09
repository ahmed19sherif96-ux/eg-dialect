# Egyptian-Arabic Restaurant Voice Agent (POC)

A browser-based call-center demo. The caller talks in Egyptian Arabic, and a speech-to-speech model (OpenAI Realtime, `gpt-realtime-2.1`) answers by voice in Egyptian dialect, takes the order with tools, and submits it to a mock backend.

## Run
```bash
npm install
cp .env.example .env     # then put your OpenAI key in .env
npm run dev
```
Open http://localhost:5173, click **ابدأ المكالمة** (Start call), allow the microphone, and start talking.

Try: "عايز اتنين كشري كبير وبيبسي" → "بكام الحساب؟" → give a name, phone, and address → confirm.
Placed orders are printed in the server terminal and listed at `GET http://localhost:3001/api/orders`.

## Layout
| Path | Purpose |
|---|---|
| `server/index.ts` | Express: `/session` mints a 10-minute ephemeral key; `/api/menu`; `/api/orders` (re-prices the order on the server) |
| `server/menu.ts` | Mock menu and prices (EGP), shared by server and browser |
| `web/agent.ts` | Agent persona and dialect instructions (written in Egyptian Arabic) and tools: `add_item`, `remove_item`, `get_order_summary`, `place_order` |
| `web/main.ts` | WebRTC session, voice activity detection and barge-in, transcript and order panel |
| `web/order-state.ts` | In-browser cart for the current call |

## Tuning
- **Dialect slipping into Modern Standard Arabic?** Add more example phrases to the instructions in `web/agent.ts`.
- **Voice (OpenAI):** pick from the dropdown (`marin`, `cedar`, `coral`, `sage`, and others).
- **Voice (ElevenLabs):** set `ELEVENLABS_API_KEY` and `ELEVENLABS_VOICES` (voice IDs, e.g. `سارة:abc123,منى:def456`) in `.env`. The Realtime model then replies in text only, and `web/tts-player.ts` speaks each sentence through the server's `/api/tts` proxy (`server/tts.ts`, model `eleven_flash_v2_5`). The API key stays on the server. Known limit: if the caller interrupts after the model has finished writing its reply, the model still assumes the whole reply was heard.
- **Model:** set `REALTIME_MODEL` in `.env` (for example `gpt-realtime-2.1-mini` to cut cost).
- **Turn-taking:** adjust `turnDetection.eagerness` in `web/main.ts`.

## Next steps after the POC
Phone line (Twilio or SIP; the SDK ships a SIP transport), a real POS or database, the menu from a CMS, and call recording and analytics.
# egyptionDialect
# eg-dialect
