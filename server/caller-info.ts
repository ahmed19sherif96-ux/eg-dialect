// What the agent knows about the caller when the call starts. The caller types their mobile
// number before the call (mandatory), the browser looks it up with /api/customer (which adds
// new numbers), and the result goes to the agent as a note at the top of the conversation,
// so it never asks for the number. Shared by the server (pipeline: server/pipeline/chat.ts
// turns the `caller_info` item into a developer message) and the browser (realtime: sent as
// a system message over the data channel). Must not use Node-only APIs.
import type { Language } from './restaurants.js';

export type CallerInfo = {
  /** Normalized Egyptian mobile (11 digits). */
  phone: string;
  /** Known from an earlier order; null for a new caller (or one who never ordered). */
  name: string | null;
  /** Latest delivery address, or null. */
  lastAddress: string | null;
  /** A delivery area we serve mentioned in lastAddress, or null. */
  lastAddressArea: string | null;
};

const MAX_FIELD_CHARS = 300;
const okString = (v: unknown) => typeof v === 'string' && v.length <= MAX_FIELD_CHARS;
const okNullable = (v: unknown) => v === null || okString(v);

/** True for a well-formed caller_info item (the chat endpoint accepts nothing else). */
export function validCallerInfo(item: Record<string, any>): boolean {
  return /^01\d{9}$/.test(String(item?.phone)) && okNullable(item.name) && okNullable(item.lastAddress) && okNullable(item.lastAddressArea);
}

// Quoted values come from the database (the caller's own earlier answers); strip quotes and
// newlines so they stay plain values inside our fixed wording.
const q = (v: string) => v.replace(/["«»\n\r]/g, ' ').trim();

export function callerInfoNote(info: CallerInfo, lang: Language): string {
  const { phone, name, lastAddress, lastAddressArea } = info;
  if (lang === 'en') {
    return [
      `Caller info (typed in and verified before the call): mobile ${phone}. It is already saved for this order: never ask for the mobile number, and don't read it back.`,
      name
        ? `Returning customer named "${q(name)}". The greeting already welcomed them by name; call them by it when natural, and don't ask for their name.`
        : 'Name unknown: ask for it at the name step.',
      lastAddress
        ? `Saved delivery address: "${q(lastAddress)}" (${lastAddressArea ? `area: ${q(lastAddressArea)}` : 'area not recognized'}).`
        : 'No saved delivery address.',
    ].join(' ');
  }
  return [
    `بيانات العميل (كتبها وأكدناها قبل المكالمة): الموبايل ${phone}، ومتسجل خلاص للأوردر ده. ماتسأليهوش عن رقم الموبايل أبداً، وماتقريهوش عليه.`,
    name
      ? `عميل قديم اسمه «${q(name)}». الترحيب رحّب بيه باسمه خلاص، ناديه باسمه لما يكون طبيعي، وماتسأليهوش عن اسمه.`
      : 'الاسم مش معروف: اسأليه عنه في خطوة الاسم.',
    lastAddress
      ? `عنوان التوصيل المسجل: «${q(lastAddress)}» (${lastAddressArea ? `المنطقة: ${q(lastAddressArea)}` : 'المنطقة مش معروفة'}).`
      : 'مفيش عنوان توصيل مسجل.',
  ].join(' ');
}

/**
 * "Agent ignores side talk" setting: voice detection can't tell the caller from someone
 * talking next to them, so the agent is told to judge from the words whether a turn was
 * meant for it. Pipeline: the browser adds a `side_talk` item and server/pipeline/chat.ts
 * turns it into this developer message; realtime: sent as a system message.
 */
export function sideTalkNote(lang: Language): string {
  if (lang === 'en') {
    return [
      'The caller may be in a noisy place, and people near them may talk too: someone talking to the caller, a TV, a side conversation.',
      "If what you hear clearly isn't meant for you, don't act on it and don't answer its content: carry on from where you were, or ask briefly \"Sorry, were you talking to me?\".",
      "Never add, remove or change anything in the order because of a turn that doesn't fit the conversation; confirm with the caller first.",
    ].join(' ');
  }
  return [
    'العميل ممكن يكون في مكان فيه دوشة، وممكن ناس جنبه يتكلموا: حد بيكلمه، تليفزيون، أو كلام جانبي.',
    'لو الكلام اللي سمعتيه واضح إنه مش ليكي، ماتتصرفيش على أساسه وماتروديش على محتواه: كمّلي من مكان ما كنتي، أو اسألي باختصار «معلش، حضرتك بتكلمني؟».',
    'أبداً ماتزوديش ولا تشيلي ولا تغيري حاجة في الأوردر بسبب كلام مش راكب على المكالمة؛ اتأكدي من العميل الأول.',
  ].join(' ');
}
