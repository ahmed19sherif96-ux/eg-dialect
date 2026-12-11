// How the agent's replies must sound, appended to every prompt (built-in restaurants and
// custom businesses). Pipeline: the text model's replies are read by a TTS voice. Realtime:
// the model speaks itself. Shared with the browser (shows them in the business editor), so
// no Node-only APIs here.

export const TEXT_FOR_SPEECH_NOTE_AR = `

# ردودك بتتقري بصوت
كل اللي بتكتبيه بيتحول لصوت على طول، فاكتبيه زي ما بيتنطق بالعامية المصرية بالظبط:
- الأرقام والأسعار بالكلام مش بالأرقام ("مئة وعشرين جنيه" مش "120 ج").
- من غير إيموجي، ولا نجوم، ولا شرط، ولا قوائم، ولا أي رموز أو تنسيق.
- جمل قصيرة وطبيعية زي الكلام في التليفون.`;

export const REALTIME_VOICE_NOTE_AR = `

# إنتي بتتكلمي بصوتك على طول
- اتكلمي بلهجة قاهرية مصرية طبيعية، بنبرة ودودة وسرعة عادية زي موظفة كول سنتر حقيقية.
- جمل قصيرة، ومن غير ما تقري أي رموز أو تنسيق.
- لو الصوت مش واضح أو في دوشة، اطلبي من العميل يعيد بهدوء.`;

export const TEXT_FOR_SPEECH_NOTE_EN = `

# Your replies are spoken aloud
Everything you write is turned into speech right away, so write it exactly as it should sound:
- Numbers and prices as words ("two hundred and ten pounds", not "210 EGP").
- No emoji, asterisks, dashes, lists, symbols or formatting.
- Short, natural sentences, like on a phone call.`;

export const REALTIME_VOICE_NOTE_EN = `

# You are speaking out loud
- Speak naturally, in a friendly tone and at a normal pace, like a real call-center agent.
- Short sentences; never read out symbols or formatting.
- If the audio is unclear or noisy, calmly ask the caller to repeat.`;
